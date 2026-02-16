export default function StatusBadge({ status }) {
  const value = String(status || "UNKNOWN").toUpperCase();
  const normalizedClass = value.startsWith("RED") ? "red" : value.toLowerCase();
  const display = value.replaceAll("_", " ");
  return <span className={`status status-${normalizedClass}`}>{display}</span>;
}
