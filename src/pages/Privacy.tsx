import { useApp } from '../ctx';
import { t } from '../i18n';

// Notice under RA 10173. Contact = front desk or a reply to any Tira email (no personal address on the page).
export function Privacy() {
  const { club } = useApp();
  return (
    <section className="wrap section" style={{ maxWidth: 720 }}>
      <div className="card stack" style={{ gap: 16 }}>
        <span className="eyebrow">{t('Data Privacy Act')}</span>
        <h2>{t('Privacy notice')}</h2>
        <p>{t('{club} is the personal information controller for this booking site under the Data Privacy Act of 2012 (RA 10173).', { club: club.name })}</p>
        <h3>{t('What we keep')}</h3>
        <p>{t('Your name, email, mobile number, bookings, payments, check-ins and no-shows. We use them only to run court bookings and contact you about them.')}</p>
        <h3>{t('Who processes it')}</h3>
        <p>{t('Supabase (database, Singapore), GitHub Pages (hosting) and Google (sign-in codes and booking emails).')}</p>
        <h3>{t('How long')}</h3>
        <p>{t('Details are anonymised after 24 months without a booking.')}</p>
        <h3>{t('Your rights')}</h3>
        <p>{t('Ask to see, correct or delete your data at the front desk, or reply to any email from {club}. We answer within 15 days.', { club: club.name })}</p>
      </div>
    </section>
  );
}
