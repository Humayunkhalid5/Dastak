// Where a customer's Raast prepayment stands, for the business portal.
const LOOK = {
  PENDING_PAYMENT: ['badge-warning', 'hourglass_top', 'Not paid yet'],
  AWAITING_VERIFICATION: ['badge-info', 'policy', 'Checking payment'],
  NEEDS_MANUAL_REVIEW: ['badge-info', 'policy', 'Checking payment'],
  SERVICE_DELIVERED: ['badge-success', 'verified', 'Paid'],
  EXPIRED: ['badge-danger', 'timer_off', 'Not paid'],
  REJECTED: ['badge-danger', 'block', 'Not paid'],
};

export const paymentLocked = (booking) => Boolean(booking?.raast?.state) && !['SERVICE_DELIVERED', 'EXEMPT'].includes(booking.raast.state);

function PaymentStateBadge({ booking, className = '' }) {
  const look = LOOK[booking?.raast?.state];
  if (!look || booking.status === 'Cancelled') return null;
  const [tone, icon, label] = look;
  return <span className={`badge ${tone} ${className}`} title="Raast prepayment"><span className="material-symbols-outlined text-[14px]">{icon}</span>{label}</span>;
}

export default PaymentStateBadge;
