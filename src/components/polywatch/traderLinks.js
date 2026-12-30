// Traders without a username get an address as their name, sometimes with an
// id appended. Show those shortened; the link still uses the full name.
export const displayName = ({ name, wallet }) =>
  (!name || /^0x[0-9a-f]{8,}/i.test(name) ? `${wallet.slice(0, 6)}…${wallet.slice(-4)}` : name);

// A name cut to the start of the address isn't a real profile name.
export const profileUrl = ({ name, wallet }) =>
  (!name || wallet.startsWith(name.toLowerCase())
    ? `https://polymarket.com/profile/${wallet}`
    : `https://polymarket.com/@${encodeURIComponent(name)}`);
