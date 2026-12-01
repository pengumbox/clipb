import './style.css'

type SignalKind = 'offer' | 'answer'

interface SignalPayload {
  type: SignalKind
  sdp: string
}

const elements = {
  statusDot: requiredElement<HTMLSpanElement>('status-dot'),
  statusText: requiredElement<HTMLSpanElement>('status-text'),
  createOffer: requiredElement<HTMLButtonElement>('create-offer'),
  offerOutput: requiredElement<HTMLTextAreaElement>('offer-output'),
  copyOffer: requiredElement<HTMLButtonElement>('copy-offer'),
  answerInput: requiredElement<HTMLTextAreaElement>('answer-input'),
  applyAnswer: requiredElement<HTMLButtonElement>('apply-answer'),
  offerInput: requiredElement<HTMLTextAreaElement>('offer-input'),
  createAnswer: requiredElement<HTMLButtonElement>('create-answer'),
  answerOutput: requiredElement<HTMLTextAreaElement>('answer-output'),
  copyAnswer: requiredElement<HTMLButtonElement>('copy-answer'),
  reset: requiredElement<HTMLButtonElement>('reset'),
  log: requiredElement<HTMLOListElement>('log'),
}

let peerConnection: RTCPeerConnection | undefined
let dataChannel: RTCDataChannel | undefined
let pairingRole: 'initiator' | 'responder' | undefined

elements.createOffer.addEventListener('click', () => void createOffer())
elements.createAnswer.addEventListener('click', () => void createAnswer())
elements.applyAnswer.addEventListener('click', () => void applyAnswer())
elements.copyOffer.addEventListener('click', () => void copyText(elements.offerOutput.value, 'Offer copied.'))
elements.copyAnswer.addEventListener('click', () => void copyText(elements.answerOutput.value, 'Answer copied.'))
elements.answerInput.addEventListener('input', updateApplyAnswerAvailability)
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
  pairingRole = role

  const connection = new RTCPeerConnection({ iceServers: [] })
  connection.addEventListener('connectionstatechange', () => {
    const state = connection.connectionState
    if (state === 'connected') {
      setStatus('connected', 'Connected directly')
      addLog('The direct data channel is ready.')
      return
    }
    if (state === 'failed') {
      setStatus('error', 'Connection failed')
      addLog('Connection failed. Check that both devices share the same local network.')
      return
    }
    if (state === 'disconnected') {
      setStatus('waiting', 'Connection interrupted')
      addLog('Connection was interrupted.')
    }
  })
  connection.addEventListener('iceconnectionstatechange', () => {
    if (connection.iceConnectionState === 'checking') {
      setStatus('waiting', 'Finding a direct route…')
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
    setStatus('waiting', 'Offer ready')
    addLog('Offer is ready. Copy it to the second device.')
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
    setStatus('waiting', 'Answer ready')
    addLog('Answer is ready. Return it to the first device.')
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
  channel.addEventListener('open', () => {
    setStatus('connected', 'Connected directly')
    addLog('Data channel opened.')
    channel.send('hello from clipb')
  })
  channel.addEventListener('message', (event) => {
    addLog(`Received: ${String(event.data)}`)
  })
  channel.addEventListener('close', () => {
    if (peerConnection?.connectionState !== 'closed') {
      setStatus('waiting', 'Data channel closed')
      addLog('Data channel closed.')
    }
  })
  channel.addEventListener('error', () => {
    setStatus('error', 'Data channel error')
    addLog('The data channel reported an error.')
  })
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
}

function clearResponderOutput(): void {
  elements.answerOutput.value = ''
  elements.copyAnswer.disabled = true
}

function closeConnection(): void {
  dataChannel?.close()
  peerConnection?.close()
  dataChannel = undefined
  peerConnection = undefined
  pairingRole = undefined
}

function reset(): void {
  closeConnection()
  elements.offerOutput.value = ''
  elements.answerInput.value = ''
  elements.offerInput.value = ''
  elements.answerOutput.value = ''
  elements.copyOffer.disabled = true
  elements.copyAnswer.disabled = true
  elements.applyAnswer.disabled = true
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

