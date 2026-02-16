export default function AlertsList({ alerts }) {
  if (!alerts?.length) {
    return <p className="muted">No active alerts.</p>;
  }

  return (
    <ul className="alerts-list">
      {alerts.map((alert) => (
        <li key={`${alert.rule_id}-${alert.message}`} className={`alert alert-${String(alert.severity).toLowerCase()}`}>
          <strong>{alert.severity}</strong>
          <span>{alert.message}</span>
        </li>
      ))}
    </ul>
  );
}
