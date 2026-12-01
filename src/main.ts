import './style.css'
import { BrowserQRCodeReader, type IScannerControls } from '@zxing/browser'
import QRCode from 'qrcode'

type SignalKind = 'offer' | 'answer'
type ScanTarget = SignalKind
type ConnectionProblem = 'failed' | 'interrupted'

interface SignalPayload {
  type: SignalKind
  sdp: string
}

interface ControlMessage {
  version: 1
  type: 'hello' | 'clipboard-start' | 'clipboard-end'
  id?: string
  bytes?: number
  chunks?: number
}

interface IncomingClipboard {
  id: string
  bytes: number
  chunks: number
  parts: Uint8Array[]
  receivedBytes: number
}

const MAX_CLIPBOARD_BYTES = 256 * 1024
const CHUNK_SIZE = 16 * 1024
const HIGH_WATER_MARK = 128 * 1024
const LOW_WATER_MARK = 64 * 1024

const elements = {
  statusDot: requiredElement<HTMLSpanElement>('status-dot'),
  statusText: requiredElement<HTMLSpanElement>('status-text'),
  connectionHelp: requiredElement<HTMLElement>('connection-help'),
  connectionHelpHeading: requiredElement<HTMLHeadingElement>('connection-help-heading'),
  connectionHelpMessage: requiredElement<HTMLParagraphElement>('connection-help-message'),
  retryConnection: requiredElement<HTMLButtonElement>('retry-connection'),
  createOffer: requiredElement<HTMLButtonElement>('create-offer'),
  offerOutput: requiredElement<HTMLTextAreaElement>('offer-output'),
  copyOffer: requiredElement<HTMLButtonElement>('copy-offer'),
  offerQrPanel: requiredElement<HTMLDivElement>('offer-qr-panel'),
  offerQr: requiredElement<HTMLCanvasElement>('offer-qr'),
  answerInput: requiredElement<HTMLTextAreaElement>('answer-input'),
  applyAnswer: requiredElement<HTMLButtonElement>('apply-answer'),
  scanAnswer: requiredElement<HTMLButtonElement>('scan-answer'),
  offerInput: requiredElement<HTMLTextAreaElement>('offer-input'),
  createAnswer: requiredElement<HTMLButtonElement>('create-answer'),
  scanOffer: requiredElement<HTMLButtonElement>('scan-offer'),
  answerOutput: requiredElement<HTMLTextAreaElement>('answer-output'),
  copyAnswer: requiredElement<HTMLButtonElement>('copy-answer'),
  answerQrPanel: requiredElement<HTMLDivElement>('answer-qr-panel'),
  answerQr: requiredElement<HTMLCanvasElement>('answer-qr'),
  clipboardPanel: requiredElement<HTMLElement>('clipboard-panel'),
  clipboardStatus: requiredElement<HTMLParagraphElement>('clipboard-status'),
  sendClipboard: requiredElement<HTMLButtonElement>('send-clipboard'),
  receivedText: requiredElement<HTMLTextAreaElement>('received-text'),
  copyReceived: requiredElement<HTMLButtonElement>('copy-received'),
  clearReceived: requiredElement<HTMLButtonElement>('clear-received'),
  scanDialog: requiredElement<HTMLDialogElement>('scan-dialog'),
  closeScanner: requiredElement<HTMLButtonElement>('close-scanner'),
  scanHelp: requiredElement<HTMLParagraphElement>('scan-help'),
  scannerVideo: requiredElement<HTMLVideoElement>('scanner-video'),
  reset: requiredElement<HTMLButtonElement>('reset'),
  log: requiredElement<HTMLOListElement>('log'),
}

let peerConnection: RTCPeerConnection | undefined
let dataChannel: RTCDataChannel | undefined
let pairingRole: 'initiator' | 'responder' | undefined
const qrReader = new BrowserQRCodeReader()
let scannerControls: IScannerControls | undefined
let activeScan: ScanTarget | undefined
let incomingClipboard: IncomingClipboard | undefined
let isSendingClipboard = false
let connectionProblem: ConnectionProblem | undefined

elements.createOffer.addEventListener('click', () => void createOffer())
elements.createAnswer.addEventListener('click', () => void createAnswer())
elements.applyAnswer.addEventListener('click', () => void applyAnswer())
elements.copyOffer.addEventListener('click', () => void copyText(elements.offerOutput.value, 'Offer copied.'))
elements.copyAnswer.addEventListener('click', () => void copyText(elements.answerOutput.value, 'Answer copied.'))
elements.answerInput.addEventListener('input', updateApplyAnswerAvailability)
elements.scanOffer.addEventListener('click', () => void startScanner('offer'))
elements.scanAnswer.addEventListener('click', () => void startScanner('answer'))
elements.closeScanner.addEventListener('click', () => elements.scanDialog.close())
elements.scanDialog.addEventListener('close', stopScanner)
elements.sendClipboard.addEventListener('click', () => void sendClipboard())
elements.copyReceived.addEventListener('click', () => void copyReceivedText())
elements.clearReceived.addEventListener('click', clearReceivedClipboard)
elements.retryConnection.addEventListener('click', restartPairing)
elements.reset.addEventListener('click', reset)

function requiredElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!(element instanceof HTMLElement)) {
    throw new Error(`Missing #${id}`)
  }
  return element as T
}

function createPeerConnection(role: 'initiator' | 'responder'): RTCPeerConnection {
  closeConnection()
  clearConnectionHelp()
  pairingRole = role

  const connection = new RTCPeerConnection({ iceServers: [] })
  connection.addEventListener('connectionstatechange', () => {
    if (peerConnection !== connection) {
      return
    }
    const state = connection.connectionState
    if (state === 'connected') {
      clearConnectionHelp()
      setStatus('connected', 'Connected directly')
      addLog('The direct data channel is ready.')
      return
    }
    if (state === 'failed') {
      setClipboardAvailable(false)
      reportConnectionProblem('failed')
      return
    }
    if (state === 'disconnected') {
      setClipboardAvailable(false)
      reportConnectionProblem('interrupted')
      return
    }
    if (state === 'connecting') {
      setStatus('waiting', 'Connecting directly…')
    }
  })
  connection.addEventListener('iceconnectionstatechange', () => {
    if (peerConnection !== connection) {
      return
    }
    if (connection.iceConnectionState === 'checking') {
      setStatus('waiting', 'Finding a direct route…')
    } else if (connection.iceConnectionState === 'failed') {
      setClipboardAvailable(false)
      reportConnectionProblem('failed')
    }
  })
  connection.addEventListener('datachannel', (event) => {
    dataChannel = event.channel
    attachDataChannel(dataChannel)
    addLog('Received the data channel from the first device.')
  })

  peerConnection = connection
  return connection
}

async function createOffer(): Promise<void> {
  try {
    clearExchangeFields()
    const connection = createPeerConnection('initiator')
    dataChannel = connection.createDataChannel('clipb')
    attachDataChannel(dataChannel)
    setStatus('working', 'Creating offer…')
    addLog('Creating an offer with local-network candidates only.')

    await connection.setLocalDescription(await connection.createOffer())
    await waitForIceGathering(connection)
    elements.offerOutput.value = serializeDescription(connection.localDescription, 'offer')
    elements.copyOffer.disabled = false
    await renderQr(elements.offerOutput.value, 'offer')
    setStatus('waiting', 'Offer ready')
    addLog('Offer is ready. Scan it on the second device, or use the text fallback.')
  } catch (error) {
    handleError('Could not create the offer.', error)
  }
}

async function createAnswer(): Promise<void> {
  try {
    const offer = parseDescription(elements.offerInput.value, 'offer')
    clearResponderOutput()
    const connection = createPeerConnection('responder')
    setStatus('working', 'Creating answer…')
    await connection.setRemoteDescription(offer)
    await connection.setLocalDescription(await connection.createAnswer())
    await waitForIceGathering(connection)
    elements.answerOutput.value = serializeDescription(connection.localDescription, 'answer')
    elements.copyAnswer.disabled = false
    await renderQr(elements.answerOutput.value, 'answer')
    setStatus('waiting', 'Answer ready')
    addLog('Answer is ready. Return it to the first device, or use the text fallback.')
  } catch (error) {
    handleError('Could not create the answer. Check that the offer is complete.', error)
  }
}

async function applyAnswer(): Promise<void> {
  try {
    if (!peerConnection || pairingRole !== 'initiator') {
      throw new Error('Create an offer on this device before accepting an answer.')
    }
    const answer = parseDescription(elements.answerInput.value, 'answer')
    await peerConnection.setRemoteDescription(answer)
    elements.applyAnswer.disabled = true
    setStatus('waiting', 'Connecting directly…')
    addLog('Answer accepted. Checking the local connection.')
  } catch (error) {
    handleError('Could not accept the answer.', error)
  }
}

function attachDataChannel(channel: RTCDataChannel): void {
  channel.binaryType = 'arraybuffer'
  channel.bufferedAmountLowThreshold = LOW_WATER_MARK
  channel.addEventListener('open', () => {
    if (dataChannel !== channel) {
      return
    }
    setStatus('connected', 'Connected directly')
    addLog('Data channel opened.')
    setClipboardAvailable(true)
    sendControlMessage(channel, { version: 1, type: 'hello' })
  })
  channel.addEventListener('message', (event) => {
    if (dataChannel === channel) {
      void handleDataMessage(event.data)
    }
  })
  channel.addEventListener('close', () => {
    if (dataChannel === channel && peerConnection?.connectionState !== 'closed') {
      setClipboardAvailable(false)
      reportConnectionProblem('interrupted')
    }
  })
  channel.addEventListener('error', () => {
    if (dataChannel === channel) {
      setClipboardAvailable(false)
      reportConnectionProblem('interrupted')
    }
  })
}

async function sendClipboard(): Promise<void> {
  const channel = dataChannel
  if (!channel || channel.readyState !== 'open' || isSendingClipboard) {
    return
  }

  try {
    const text = await navigator.clipboard.readText()
    const bytes = new TextEncoder().encode(text)
    if (bytes.byteLength > MAX_CLIPBOARD_BYTES) {
      throw new Error(`Clipboard text is larger than the ${formatBytes(MAX_CLIPBOARD_BYTES)} limit.`)
    }

    isSendingClipboard = true
    elements.sendClipboard.disabled = true
    elements.clipboardStatus.textContent = `Sending ${formatBytes(bytes.byteLength)}…`

    const id = createMessageId()
    const chunks = Math.ceil(bytes.byteLength / CHUNK_SIZE)
    sendControlMessage(channel, { version: 1, type: 'clipboard-start', id, bytes: bytes.byteLength, chunks })

    for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
      await waitForChannelSpace(channel)
      channel.send(bytes.slice(offset, offset + CHUNK_SIZE))
    }

    await waitForChannelSpace(channel)
    sendControlMessage(channel, { version: 1, type: 'clipboard-end', id })
    elements.clipboardStatus.textContent = `Sent ${formatBytes(bytes.byteLength)} directly.`
    addLog(`Sent clipboard text (${formatBytes(bytes.byteLength)}).`)
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown error.'
    elements.clipboardStatus.textContent = `Could not send clipboard: ${detail}`
    addLog(`Could not send clipboard. ${detail}`)
  } finally {
    isSendingClipboard = false
    if (dataChannel?.readyState === 'open') {
      elements.sendClipboard.disabled = false
    }
  }
}

async function handleDataMessage(data: unknown): Promise<void> {
  if (typeof data === 'string') {
    handleControlMessage(data)
    return
  }
  if (data instanceof ArrayBuffer) {
    acceptClipboardChunk(new Uint8Array(data))
    return
  }
  if (data instanceof Blob) {
    acceptClipboardChunk(new Uint8Array(await data.arrayBuffer()))
  }
}

function handleControlMessage(value: string): void {
  let message: unknown
  try {
    message = JSON.parse(value)
  } catch {
    addLog('Ignored an unrecognised data-channel message.')
    return
  }

  if (!isControlMessage(message)) {
    addLog('Ignored an invalid data-channel control message.')
    return
  }
  if (message.type === 'hello') {
    addLog('Paired device is ready.')
  } else if (message.type === 'clipboard-start') {
    startIncomingClipboard(message)
  } else {
    finishIncomingClipboard(message)
  }
}

function startIncomingClipboard(message: ControlMessage): void {
  if (!isClipboardStart(message)) {
    addLog('Ignored an invalid clipboard transfer.')
    return
  }
  if (incomingClipboard) {
    addLog('Discarded an incomplete clipboard transfer.')
  }
  incomingClipboard = {
    id: message.id,
    bytes: message.bytes,
    chunks: message.chunks,
    parts: [],
    receivedBytes: 0,
  }
  elements.clipboardStatus.textContent = `Receiving ${formatBytes(message.bytes)}…`
}

function acceptClipboardChunk(chunk: Uint8Array): void {
  if (!incomingClipboard || chunk.byteLength > CHUNK_SIZE || incomingClipboard.parts.length >= incomingClipboard.chunks) {
    addLog('Ignored an unexpected clipboard chunk.')
    return
  }
  if (incomingClipboard.receivedBytes + chunk.byteLength > incomingClipboard.bytes) {
    incomingClipboard = undefined
    elements.clipboardStatus.textContent = 'Discarded an invalid clipboard transfer.'
    addLog('Discarded a clipboard transfer that exceeded its declared size.')
    return
  }
  incomingClipboard.parts.push(chunk)
  incomingClipboard.receivedBytes += chunk.byteLength
}

function finishIncomingClipboard(message: ControlMessage): void {
  if (!isClipboardEnd(message) || !incomingClipboard || incomingClipboard.id !== message.id) {
    addLog('Ignored an unexpected clipboard transfer end.')
    return
  }

  const transfer = incomingClipboard
  incomingClipboard = undefined
  if (transfer.parts.length !== transfer.chunks || transfer.receivedBytes !== transfer.bytes) {
    elements.clipboardStatus.textContent = 'Clipboard transfer was incomplete.'
    addLog('Clipboard transfer was incomplete.')
    return
  }

  const combined = new Uint8Array(transfer.bytes)
  let offset = 0
  for (const part of transfer.parts) {
    combined.set(part, offset)
    offset += part.byteLength
  }
  elements.receivedText.value = new TextDecoder().decode(combined)
  elements.copyReceived.disabled = false
  elements.clearReceived.disabled = false
  elements.clipboardStatus.textContent = `Received ${formatBytes(transfer.bytes)} directly.`
  addLog(`Received clipboard text (${formatBytes(transfer.bytes)}).`)
}

function sendControlMessage(channel: RTCDataChannel, message: ControlMessage): void {
  channel.send(JSON.stringify(message))
}

function isControlMessage(value: unknown): value is ControlMessage {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const message = value as Record<string, unknown>
  return message.version === 1
    && (message.type === 'hello' || message.type === 'clipboard-start' || message.type === 'clipboard-end')
}

function isClipboardStart(message: ControlMessage): message is ControlMessage & Required<Pick<ControlMessage, 'id' | 'bytes' | 'chunks'>> {
  return typeof message.id === 'string'
    && message.id.length > 0
    && message.id.length <= 100
    && typeof message.bytes === 'number'
    && Number.isInteger(message.bytes)
    && message.bytes >= 0
    && message.bytes <= MAX_CLIPBOARD_BYTES
    && typeof message.chunks === 'number'
    && Number.isInteger(message.chunks)
    && message.chunks >= 0
    && message.chunks === Math.ceil(message.bytes / CHUNK_SIZE)
}

function isClipboardEnd(message: ControlMessage): message is ControlMessage & Required<Pick<ControlMessage, 'id'>> {
  return typeof message.id === 'string' && message.id.length > 0 && message.id.length <= 100
}

async function waitForChannelSpace(channel: RTCDataChannel): Promise<void> {
  if (channel.readyState !== 'open') {
    throw new Error('The direct connection closed before sending finished.')
  }
  if (channel.bufferedAmount <= HIGH_WATER_MARK) {
    return
  }

  await new Promise<void>((resolve, reject) => {
    const cleanup = (done: () => void) => {
      channel.removeEventListener('bufferedamountlow', onLow)
      channel.removeEventListener('close', onClose)
      done()
    }
    const onLow = () => cleanup(resolve)
    const onClose = () => cleanup(() => reject(new Error('The direct connection closed before sending finished.')))
    channel.addEventListener('bufferedamountlow', onLow, { once: true })
    channel.addEventListener('close', onClose, { once: true })
  })
}

async function copyReceivedText(): Promise<void> {
  try {
    await navigator.clipboard.writeText(elements.receivedText.value)
    elements.clipboardStatus.textContent = 'Received text copied to your clipboard.'
    addLog('Copied received text to the clipboard.')
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown error.'
    elements.clipboardStatus.textContent = `Could not copy received text: ${detail}`
  }
}

function clearReceivedClipboard(): void {
  elements.receivedText.value = ''
  elements.copyReceived.disabled = true
  elements.clearReceived.disabled = true
  if (dataChannel?.readyState === 'open') {
    elements.clipboardStatus.textContent = 'Ready to send text directly to the paired device.'
  }
}

function setClipboardAvailable(connected: boolean): void {
  elements.clipboardPanel.hidden = !connected
  elements.sendClipboard.disabled = !connected || isSendingClipboard
  if (!connected) {
    incomingClipboard = undefined
  } else if (!elements.receivedText.value) {
    elements.clipboardStatus.textContent = 'Ready to send text directly to the paired device.'
  }
}

function createMessageId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KiB`
}

async function waitForIceGathering(connection: RTCPeerConnection): Promise<void> {
  if (connection.iceGatheringState === 'complete') {
    return
  }

  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup()
      reject(new Error('Timed out while gathering local connection details.'))
    }, 10_000)

    const onStateChange = () => {
      if (connection.iceGatheringState === 'complete') {
        cleanup()
        resolve()
      }
    }
    const cleanup = () => {
      window.clearTimeout(timeout)
      connection.removeEventListener('icegatheringstatechange', onStateChange)
    }
    connection.addEventListener('icegatheringstatechange', onStateChange)
  })
}

function serializeDescription(description: RTCSessionDescription | null, expectedType: SignalKind): string {
  if (!description || description.type !== expectedType || !description.sdp) {
    throw new Error(`The ${expectedType} is incomplete.`)
  }
  return JSON.stringify({ type: description.type, sdp: description.sdp })
}

function parseDescription(value: string, expectedType: SignalKind): RTCSessionDescriptionInit {
  let payload: unknown
  try {
    payload = JSON.parse(value.trim())
  } catch {
    throw new Error('This is not valid pairing data.')
  }

  if (!isSignalPayload(payload) || payload.type !== expectedType) {
    throw new Error(`Expected a valid ${expectedType}.`)
  }
  return payload
}

async function renderQr(value: string, kind: SignalKind): Promise<void> {
  const panel = kind === 'offer' ? elements.offerQrPanel : elements.answerQrPanel
  const canvas = kind === 'offer' ? elements.offerQr : elements.answerQr
  try {
    const payload = await encodeQrPayload(value)
    await QRCode.toCanvas(canvas, payload, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 300,
      color: { dark: '#1f2933', light: '#ffffff' },
    })
    panel.hidden = false
  } catch (error) {
    panel.hidden = true
    const detail = error instanceof Error ? error.message : 'The pairing data is too large.'
    addLog(`QR could not be generated. The text fallback is still available. ${detail}`)
  }
}

async function startScanner(target: ScanTarget): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) {
    handleError('Camera scanning is not available in this browser.', new Error('No camera API.'))
    return
  }

  try {
    stopScanner()
    activeScan = target
    elements.scanHelp.textContent = target === 'offer'
      ? 'Point the camera at the first device’s offer QR code.'
      : 'Point the camera at the second device’s answer QR code.'
    if (!elements.scanDialog.open) {
      elements.scanDialog.showModal()
    }

    scannerControls = await qrReader.decodeFromConstraints(
      { audio: false, video: { facingMode: { ideal: 'environment' } } },
      elements.scannerVideo,
      (result, _error, controls) => {
        if (!result || activeScan !== target) {
          return
        }
        scannerControls = controls
        void acceptScannedPayload(result.getText(), target)
      },
    )
  } catch (error) {
    if (elements.scanDialog.open) {
      elements.scanDialog.close()
    }
    handleError('Could not start the camera.', error)
  }
}

async function acceptScannedPayload(value: string, target: ScanTarget): Promise<void> {
  try {
    stopScanner()
    if (elements.scanDialog.open) {
      elements.scanDialog.close()
    }
    const description = parseDescription(await decodeQrPayload(value), target)
    const destination = target === 'offer' ? elements.offerInput : elements.answerInput
    destination.value = JSON.stringify(description)
    if (target === 'answer') {
      updateApplyAnswerAvailability()
    }
    setStatus('waiting', `${target === 'offer' ? 'Offer' : 'Answer'} scanned`)
    addLog(`${target === 'offer' ? 'Offer' : 'Answer'} scanned. Continue with the matching button.`)
  } catch (error) {
    handleError('That is not a valid clipb pairing code.', error)
  }
}

async function encodeQrPayload(value: string): Promise<string> {
  const raw = new TextEncoder().encode(value)
  if (typeof CompressionStream === 'undefined') {
    return `clipb:v1:raw:${toBase64Url(raw)}`
  }
  const compressed = await transformBytes(raw, new CompressionStream('deflate-raw'))
  return `clipb:v1:deflate:${toBase64Url(compressed)}`
}

async function decodeQrPayload(value: string): Promise<string> {
  const match = /^clipb:v1:(raw|deflate):([A-Za-z0-9_-]+)$/.exec(value.trim())
  if (!match) {
    throw new Error('This is not a clipb QR payload.')
  }
  const bytes = fromBase64Url(match[2])
  if (match[1] === 'raw') {
    return new TextDecoder().decode(bytes)
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot read compressed pairing codes.')
  }
  return new TextDecoder().decode(await transformBytes(bytes, new DecompressionStream('deflate-raw')))
}

async function transformBytes(
  bytes: Uint8Array,
  stream: CompressionStream | DecompressionStream,
): Promise<Uint8Array> {
  const input = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(input).set(bytes)
  const transformed = new Blob([input]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(transformed).arrayBuffer())
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
  const binary = atob(padded)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function isSignalPayload(value: unknown): value is SignalPayload {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate = value as Record<string, unknown>
  return (candidate.type === 'offer' || candidate.type === 'answer') && typeof candidate.sdp === 'string'
}

async function copyText(value: string, confirmation: string): Promise<void> {
  if (!value) {
    return
  }
  try {
    await navigator.clipboard.writeText(value)
    addLog(confirmation)
  } catch {
    addLog('Select and copy the pairing text manually.')
  }
}

function updateApplyAnswerAvailability(): void {
  elements.applyAnswer.disabled = pairingRole !== 'initiator' || !elements.answerInput.value.trim()
}

function clearExchangeFields(): void {
  elements.offerOutput.value = ''
  elements.answerInput.value = ''
  elements.answerOutput.value = ''
  elements.copyOffer.disabled = true
  elements.copyAnswer.disabled = true
  elements.applyAnswer.disabled = true
  hideQrPanel(elements.offerQrPanel)
  hideQrPanel(elements.answerQrPanel)
}

function clearResponderOutput(): void {
  elements.answerOutput.value = ''
  elements.copyAnswer.disabled = true
}

function closeConnection(): void {
  setClipboardAvailable(false)
  clearReceivedClipboard()
  dataChannel?.close()
  peerConnection?.close()
  dataChannel = undefined
  peerConnection = undefined
  pairingRole = undefined
}

function stopScanner(): void {
  activeScan = undefined
  scannerControls?.stop()
  scannerControls = undefined
  elements.scannerVideo.srcObject = null
}

function hideQrPanel(panel: HTMLDivElement): void {
  panel.hidden = true
}

function reportConnectionProblem(problem: ConnectionProblem): void {
  if (connectionProblem === problem) {
    return
  }
  connectionProblem = problem
  elements.connectionHelp.hidden = false

  if (problem === 'failed') {
    setStatus('error', 'Could not find a direct route')
    elements.connectionHelpHeading.textContent = 'Couldn’t connect directly'
    elements.connectionHelpMessage.textContent = 'The pairing exchange finished, but the browsers could not find a usable local route.'
    addLog('Connection failed to establish a direct local route.')
    return
  }

  setStatus('waiting', 'Connection interrupted')
  elements.connectionHelpHeading.textContent = 'Connection interrupted'
  elements.connectionHelpMessage.textContent = 'The direct connection stopped. It may recover briefly; start over if it does not.'
  addLog('Direct connection was interrupted.')
}

function clearConnectionHelp(): void {
  connectionProblem = undefined
  elements.connectionHelp.hidden = true
}

function restartPairing(): void {
  reset()
  elements.createOffer.focus()
}

function reset(): void {
  if (elements.scanDialog.open) {
    elements.scanDialog.close()
  }
  stopScanner()
  closeConnection()
  elements.offerOutput.value = ''
  elements.answerInput.value = ''
  elements.offerInput.value = ''
  elements.answerOutput.value = ''
  elements.copyOffer.disabled = true
  elements.copyAnswer.disabled = true
  elements.applyAnswer.disabled = true
  clearReceivedClipboard()
  hideQrPanel(elements.offerQrPanel)
  hideQrPanel(elements.answerQrPanel)
  clearConnectionHelp()
  setStatus('idle', 'Ready to pair')
  elements.log.replaceChildren(createLogItem('Use one device for each step.'))
}

function setStatus(kind: 'idle' | 'working' | 'waiting' | 'connected' | 'error', text: string): void {
  elements.statusDot.dataset.state = kind
  elements.statusText.textContent = text
}

function addLog(message: string): void {
  elements.log.prepend(createLogItem(message))
}

function createLogItem(message: string): HTMLLIElement {
  const item = document.createElement('li')
  const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date())
  item.textContent = `${time} — ${message}`
  return item
}

function handleError(prefix: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : 'Unknown error.'
  setStatus('error', prefix)
  addLog(`${prefix} ${detail}`)
}

