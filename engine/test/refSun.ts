/**
 * TEST-ONLY independent solar position (NOAA spreadsheet formulas:
 * declination + equation of time + hour angle). Used to cross-check SunCalc.
 * Geometric altitude (no refraction), like SunCalc.getPosition.
 */
const D = Math.PI / 180;

export function refSun(instant: Date, lat: number, lon: number): { altitudeDeg: number; bearingDeg: number } {
  const ms = instant.getTime();
  const jd = ms / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;

  const L0 = (((280.46646 + T * (36000.76983 + T * 0.0003032)) % 360) + 360) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C =
    Math.sin(M * D) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * M * D) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * M * D) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * D);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * D);
  const decl = Math.asin(Math.sin(eps * D) * Math.sin(lambda * D)); // radians

  const y = Math.tan((eps / 2) * D) ** 2;
  const eotMin =
    4 *
    (1 / D) *
    (y * Math.sin(2 * L0 * D) -
      2 * e * Math.sin(M * D) +
      4 * e * y * Math.sin(M * D) * Math.cos(2 * L0 * D) -
      0.5 * y * y * Math.sin(4 * L0 * D) -
      1.25 * e * e * Math.sin(2 * M * D));

  const utcMinOfDay = (((ms / 60000) % 1440) + 1440) % 1440;
  const trueSolarMin = utcMinOfDay + eotMin + 4 * lon;
  const ha = (trueSolarMin / 4 - 180) * D; // hour angle, radians, positive west (afternoon)

  const phi = lat * D;
  const cosZ = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(ha);
  const altitudeDeg = 90 - Math.acos(Math.max(-1, Math.min(1, cosZ))) / D;

  // Azimuth from south, positive west; +180 gives a compass bearing.
  const azS = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi));
  const bearingDeg = ((azS / D + 180) % 360 + 360) % 360;
  return { altitudeDeg, bearingDeg };
}
