import { useApp } from '../ctx';
import { ahead } from '../components/BookingSheet';
import { hoursText, peso } from '../lib';
import { t } from '../i18n';

/** Short answers to what people ask the desk. One line each, no essays. */
export function Help() {
  const { club } = useApp();
  const dp = club.dp;
  const fee = dp?.enabled ? peso(dp.per_hour_cents) : '';
  const refund = ahead(dp?.refund_min ?? 2880);
  const qa: [string, string][] = [
    [t('How do I book?'), t('Tap an open slot, type the code we email you, then show your booking code at the desk.')],
    [t('How far ahead can I book?'), t('Today and the next {n} days.', { n: club.public_window_days })],
    [t('What does it cost?'), t('{price} per court per hour.', { price: peso(club.price_per_hour_cents) })],
    ...(dp?.enabled ? [[t('What is the reservation fee?'), t('{fee} per hour by GCash or Maya for peak times and 2-hour games. It comes off your total.', { fee })] as [string, string]] : []),
    [t('How do I cancel?'), t('My bookings → Cancel. Free up to {t} before.', { t: ahead(club.cancel_cutoff_min) })],
    [t('Do I get my fee back?'), t('Yes, if you cancel at least {t} before. After that it is kept.', { t: refund })],
    [t('The club cancelled my booking. Now what?'), t('You get an email with the reason. Any fee you paid is refunded in full. Book another time or ask the desk.')],
    [t('My fee was rejected.'), t('The desk could not match your reference number. Reply to the email with your GCash receipt and we will sort it out.')],
    [t('What is a no-show?'), t('Not arriving for your booking. At 3, online booking pauses. Cancel early if you can’t make it.')],
    [t('Can I book both courts?'), t('Yes, for groups and clubs. We ask once to make sure it isn’t a mistake.')],
    [t('Can I change my time?'), t('Cancel and book again, or ask the desk to move it.')],
    [t('I didn’t get the code.'), t('Check Spam or Promotions, then tap Resend code.')],
  ];
  return (
    <section className="wrap section stack" style={{ maxWidth: 820, gap: 28 }}>
      <h2 className="tx-grid">{t('Help & FAQ')}</h2>
      <div className="faq">
        {qa.map(([q, a], i) => (
          <details key={i} className="faq-item">
            <summary><span className="faq-n num">{i + 1}</span><span className="faq-q">{q}</span><i aria-hidden /></summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
      <div className="card br find">
        <h3>{t('Still stuck?')}</h3>
        <span className="muted">{[t('Reply to any Tira email'), club.phone, hoursText(club) && t('Open daily, {h}', { h: hoursText(club) })].filter(Boolean).join(' · ')}</span>
      </div>
    </section>
  );
}
