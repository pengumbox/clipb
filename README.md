# clipb

A small, direct clipboard-sharing web app for devices on the same local network.

## Stage 1: manual pairing

The current build establishes a local-only WebRTC data channel by manually exchanging an offer and answer. It has no signaling server, STUN server, or TURN relay.

1. On the first device, choose **Create offer** and copy the generated text.
2. On the second device, paste it under **Second device** and choose **Create answer**.
3. Copy that answer back to the first device, paste it, and choose **Accept answer**.

Both devices must be on the same non-guest local network and must keep the page open. The next stage will replace this text exchange with QR codes.

## Development

```sh
npm install
npm run dev
```

Build a production bundle with `npm run build`.
