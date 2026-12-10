// Ethiopian (Ge'ez) calendar <-> Gregorian, via Julian Day Number.
const JD_OFFSET = 1723856;

const ethToJdn = (y, m, d) => JD_OFFSET + 365 + 365 * (y - 1) + Math.floor(y / 4) + 30 * m + d - 31;

function jdnToEth(jdn) {
  const r = (jdn - JD_OFFSET) % 1461;
  const n = (r % 365) + 365 * Math.floor(r / 1460);
  return {
    y: 4 * Math.floor((jdn - JD_OFFSET) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460),
    m: Math.floor(n / 30) + 1,
    d: (n % 30) + 1,
  };
}

const gregToJdn = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 86400000) + 2440588;
function jdnToGreg(jdn) {
  const dt = new Date((jdn - 2440588) * 86400000);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

const pad = (n) => String(n).padStart(2, '0');
const isoFromGreg = ({ y, m, d }) => `${y}-${pad(m)}-${pad(d)}`;

function ethToGregIso(y, m, d) {
  return isoFromGreg(jdnToGreg(ethToJdn(y, m, d)));
}
function gregIsoToEth(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return jdnToEth(gregToJdn(y, m, d));
}
const daysInEthMonth = (y, m) => (m < 13 ? 30 : y % 4 === 3 ? 6 : 5);

function isValidEth(y, m, d) {
  if (![y, m, d].every(Number.isInteger)) return false;
  if (y < 1990 || y > 2200 || m < 1 || m > 13 || d < 1) return false;
  return d <= daysInEthMonth(y, m);
}

function addDaysIso(iso, delta) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return isoFromGreg({ y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() });
}

// today's date in Addis Ababa as YYYY-MM-DD
const addisToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Addis_Ababa' }).format(new Date());

module.exports = { ethToGregIso, gregIsoToEth, isValidEth, daysInEthMonth, addDaysIso, addisToday };
