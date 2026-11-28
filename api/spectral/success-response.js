// Spectral custom function: an operation declares a success response (2xx or 3xx), or 101 for the WebSocket upgrade.
export default function successResponse(responses) {
  const codes = Object.keys(responses ?? {})
  return codes.some((code) => /^([23]\d\d|101|[23]XX)$/.test(code))
    ? []
    : [{ message: 'The operation declares no 2xx or 3xx response (101 is allowed for a WebSocket upgrade).' }]
}
