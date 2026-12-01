# clipb

A small, direct clipboard-sharing web app for devices on the same local network.

## Pairing

The app establishes a local-only WebRTC data channel. It has no signaling server, STUN server, or TURN relay.

1. On the first device, choose **Create offer**.
2. On the second device, choose **Scan offer**, scan the displayed code, then choose **Create answer**.
3. On the first device, choose **Scan answer**, scan the returned code, then choose **Accept answer**.

Manual copy/paste remains available as a fallback. Both devices must be on the same non-guest local network and must keep the page open.

## Development

```sh
npm install
npm run dev
```

Build a production bundle with `npm run build`.
