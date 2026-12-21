/**
 * Device IDs accepted everywhere a device is named: MQTT messages and the
 * REST pairing route. 1-64 letters, digits, '.', '_', ':' or '-'.
 */
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

export function isValidDeviceId(value) {
  return typeof value === "string" && DEVICE_ID_PATTERN.test(value);
}
