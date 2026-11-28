// Spectral custom function: an operation declares at least one 4xx response (a code from 400 to 499, or 4XX).
export default function clientError(responses) {
  const codes = Object.keys(responses ?? {})
  return codes.some((code) => /^4(\d\d|XX)$/.test(code))
    ? []
    : [{ message: 'The operation declares no 4xx response.' }]
}
