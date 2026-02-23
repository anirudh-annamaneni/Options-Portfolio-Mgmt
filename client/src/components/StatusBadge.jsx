export default function StatusBadge({ status, label = "" }) {
  const value = String(status || "UNKNOWN").toUpperCase();
  const normalizedClass = value.startsWith("RED") ? "red" : value.toLowerCase();
  const display = value.replaceAll("_", " ");
  const prefix = String(label || "").trim();
  return (
    <span className={`status status-${normalizedClass}`}>
      {prefix ? `${prefix}: ${display}` : display}
    </span>
  );
}
