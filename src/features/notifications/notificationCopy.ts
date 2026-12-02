// src/features/notifications/notificationCopy.ts
//
// Client-side display copy for server-produced notifications.
//
// The producers in migration 084 store a canonical English `title` and `body`.
// That text is the source of truth and the English rendering; the maps below
// only translate it for Hindi readers. Nothing here changes the stored rows,
// the `type` vocabulary, notification routing or the Realtime payload — the
// screen renders the localized strings and falls back to the stored text
// whenever a type or a body variant is not covered.
//
// Covered types are exactly the ones migrations 084, 085 and 086 produce:
//   booking.confirmed, booking.completed, booking.pandit_assigned,
//   booking.cancelled, booking.rescheduled, booking.payment_failed,
//   booking.payment_succeeded, payment.refund_initiated,
//   payment.refund_failed, payment.refund_processed, kundli.order_status,
//   kundli.assigned, pandit.application_approved, pandit.application_rejected,
//   pandit.documents_action_required, pandit.bank_verified,
//   pandit.bank_rejected, pandit.temple_approved, pandit.temple_rejected,
//   pandit.account_suspended, pandit.account_reactivated, pandit.payout_paid,
//   pandit.review_received, the Phase 3 reminders produced by migration 087 and
//   the Phase 5 astrology lifecycle types produced by migration 088

import type { Language } from '../../shared/i18n/strings';
import type { NotificationType } from './types';

interface LocalizedPair {
  hi: string;
  en: string;
}

interface BodyVariant {
  /** Exact stored English body (or its prefix when `prefix` is true). */
  en: string;
  hi: string;
  /** True when the producer appends a booking label after the sentence. */
  prefix?: boolean;
}

interface TypeCopy {
  title: LocalizedPair;
  bodies: BodyVariant[];
}

export const NOTIFICATION_COPY: Readonly<Partial<Record<NotificationType, TypeCopy>>> = {
  'booking.confirmed': {
    title: { hi: 'पूजा बुकिंग कन्फर्म हुई', en: 'Puja Booking Confirmed' },
    bodies: [
      {
        en: 'Your Puja booking has been confirmed successfully.',
        hi: 'आपकी पूजा बुकिंग सफलतापूर्वक कन्फर्म हो गई है।',
      },
    ],
  },
  'booking.completed': {
    title: { hi: 'पूजा संपन्न हुई', en: 'Puja Completed' },
    bodies: [
      {
        en: 'Your puja has been completed. Thank you for choosing Kashi Veda.',
        hi: 'आपकी पूजा संपन्न हो गई है। काशी वेद चुनने के लिए धन्यवाद।',
      },
    ],
  },
  'booking.payment_failed': {
    // One stored title covers both terminal states; the body distinguishes a
    // gateway failure from an expired checkout, and both state that no money is
    // lost. Never claim a deduction that did not happen.
    title: { hi: 'भुगतान पूरा नहीं हुआ', en: 'Payment Not Completed' },
    bodies: [
      {
        en: 'Your booking payment was not completed before the checkout expired. If any amount was deducted, it will be refunded automatically.',
        hi: 'चेकआउट समाप्त होने से पहले आपकी बुकिंग का भुगतान पूरा नहीं हो सका। यदि कोई राशि कटी है तो वह स्वतः वापस कर दी जाएगी।',
      },
      {
        en: 'Your balance payment checkout expired. You can retry the balance payment from your booking.',
        hi: 'आपके बैलेंस भुगतान का चेकआउट समाप्त हो गया। आप अपनी बुकिंग से बैलेंस भुगतान फिर से कर सकते हैं।',
      },
      {
        en: 'Your payment could not be completed. If any amount was deducted, it will be refunded automatically.',
        hi: 'आपका भुगतान पूरा नहीं हो सका। यदि कोई राशि कटी है तो वह स्वतः वापस कर दी जाएगी।',
      },
      {
        en: 'Your balance payment could not be completed. If any amount was deducted, it will be refunded automatically.',
        hi: 'आपका बैलेंस भुगतान पूरा नहीं हो सका। यदि कोई राशि कटी है तो वह स्वतः वापस कर दी जाएगी।',
      },
    ],
  },
  'booking.payment_succeeded': {
    title: { hi: 'बैलेंस भुगतान प्राप्त हुआ', en: 'Balance Payment Received' },
    bodies: [
      {
        en: 'Your remaining dakshina balance has been received successfully.',
        hi: 'आपका शेष दक्षिणा बैलेंस सफलतापूर्वक प्राप्त हो गया है।',
      },
    ],
  },
  'booking.pandit_assigned': {
    title: { hi: 'नई बुकिंग सौंपी गई', en: 'New Booking Assigned' },
    bodies: [
      {
        // Producer form: 'A new Puja booking has been assigned to you.<label>.'
        en: 'A new Puja booking has been assigned to you.',
        hi: 'आपको एक नई पूजा बुकिंग सौंपी गई है।',
        prefix: true,
      },
    ],
  },
  'booking.cancelled': {
    title: { hi: 'बुकिंग रद्द हुई', en: 'Booking Cancelled' },
    bodies: [
      {
        en: 'Your Puja booking has been cancelled.',
        hi: 'आपकी पूजा बुकिंग रद्द कर दी गई है।',
      },
      {
        en: 'A Puja booking assigned to you has been cancelled.',
        hi: 'आपको सौंपी गई एक पूजा बुकिंग रद्द कर दी गई है।',
      },
    ],
  },
  'booking.rescheduled': {
    title: { hi: 'बुकिंग का समय बदला', en: 'Booking Rescheduled' },
    bodies: [
      {
        en: 'Your booking schedule has been updated.',
        hi: 'आपकी बुकिंग का समय बदल दिया गया है।',
      },
      {
        en: 'A booking assigned to you has been rescheduled.',
        hi: 'आपको सौंपी गई बुकिंग का समय बदल दिया गया है।',
      },
    ],
  },
  // ---------------------------------------------------------------------------
  // Phase 3 scheduled reminders (migration 087). Every stored body is
  // "<fixed prefix><date/time>." — the prefix is translated and the rendered
  // timestamp is kept verbatim, because it is produced in the database from the
  // booking/session/subscription instant.
  // ---------------------------------------------------------------------------
  'booking.upcoming_reminder': {
    title: { hi: 'आगामी पूजा रिमाइंडर', en: 'Upcoming Puja Reminder' },
    bodies: [
      {
        en: 'Reminder: your Puja is scheduled for ',
        hi: 'रिमाइंडर: आपकी पूजा निर्धारित है ',
        prefix: true,
      },
      {
        en: 'Reminder: you have a Puja booked for ',
        hi: 'रिमाइंडर: आपके लिए पूजा बुक है ',
        prefix: true,
      },
      {
        en: 'Reminder: your Puja starts in one hour: ',
        hi: 'रिमाइंडर: आपकी पूजा एक घंटे में शुरू होगी: ',
        prefix: true,
      },
      {
        en: 'Reminder: your Puja assignment starts in one hour: ',
        hi: 'रिमाइंडर: आपका पूजा कार्य एक घंटे में शुरू होगा: ',
        prefix: true,
      },
    ],
  },
  'booking.ritual_reminder': {
    title: { hi: 'पूजा शीघ्र शुरू होगी', en: 'Puja Starting Soon' },
    bodies: [
      {
        en: 'Reminder: your Puja begins in 30 minutes: ',
        hi: 'रिमाइंडर: आपकी पूजा 30 मिनट में शुरू होगी: ',
        prefix: true,
      },
      {
        en: 'Reminder: your Puja assignment begins in 30 minutes: ',
        hi: 'रिमाइंडर: आपका पूजा कार्य 30 मिनट में शुरू होगा: ',
        prefix: true,
      },
    ],
  },
  'live.session_reminder': {
    title: { hi: 'ऑनलाइन पूजा शीघ्र शुरू होगी', en: 'Online Puja Starting Soon' },
    bodies: [
      {
        en: 'Your online Puja session begins in 30 minutes: ',
        hi: 'आपका ऑनलाइन पूजा सत्र 30 मिनट में शुरू होगा: ',
        prefix: true,
      },
    ],
  },
  'astrology.subscription_expiring': {
    title: { hi: 'सदस्यता शीघ्र समाप्त होगी', en: 'Subscription Expiring Soon' },
    bodies: [
      {
        en: 'Your astrology subscription expires on ',
        hi: 'आपकी ज्योतिष सदस्यता इस तिथि पर समाप्त होगी: ',
        prefix: true,
      },
    ],
  },
  // ---------------------------------------------------------------------------
  // Phase 5 astrology lifecycle (migration 088). Subscription lifecycle copy is
  // fixed text with no amount, plan, order or payment reference; the daily
  // availability copy names no Rashi because one notification covers the whole
  // day for every entitled reader.
  // ---------------------------------------------------------------------------
  'astrology.subscription_activated': {
    title: { hi: 'ज्योतिष सदस्यता सक्रिय', en: 'Astrology Subscription Active' },
    bodies: [
      {
        en: 'Your astrology subscription is now active.',
        hi: 'आपकी ज्योतिष सदस्यता अब सक्रिय है।',
      },
    ],
  },
  'astrology.subscription_expired': {
    title: { hi: 'ज्योतिष सदस्यता समाप्त', en: 'Astrology Subscription Expired' },
    bodies: [
      {
        en: 'Your astrology subscription has expired.',
        hi: 'आपकी ज्योतिष सदस्यता समाप्त हो गई है।',
      },
    ],
  },
  'astrology.subscription_cancelled': {
    title: { hi: 'ज्योतिष सदस्यता रद्द', en: 'Astrology Subscription Cancelled' },
    bodies: [
      {
        en: 'Your astrology subscription has been cancelled.',
        hi: 'आपकी ज्योतिष सदस्यता रद्द कर दी गई है।',
      },
    ],
  },
  'astrology.daily_ready': {
    title: { hi: 'दैनिक राशिफल तैयार', en: 'Daily Horoscope Ready' },
    bodies: [
      {
        en: 'Your daily Vedic horoscope is now available. Open Daily Horoscope to read it.',
        hi: 'आपका दैनिक वैदिक राशिफल अब उपलब्ध है। पढ़ने के लिए दैनिक राशिफल खोलें।',
      },
    ],
  },
  'payment.refund_initiated': {
    // "Initiated" only — never claims the money has reached the bank.
    title: { hi: 'रिफंड शुरू हुआ', en: 'Refund Initiated' },
    bodies: [
      {
        en: 'Your refund has been initiated. It will be credited to your original payment method within 5-7 business days.',
        hi: 'आपका रिफंड शुरू कर दिया गया है। यह 5-7 कार्य दिवसों में आपके मूल भुगतान माध्यम में जमा हो जाएगा।',
      },
    ],
  },
  'payment.refund_failed': {
    title: { hi: 'रिफंड अपडेट आवश्यक', en: 'Refund Update Needed' },
    bodies: [
      {
        en: 'We could not complete your refund automatically. Our support team will contact you to finish it.',
        hi: 'हम आपका रिफंड स्वतः पूरा नहीं कर सके। हमारी सहायता टीम इसे पूरा करने के लिए आपसे संपर्क करेगी।',
      },
    ],
  },
  'payment.refund_processed': {
    title: { hi: 'रिफंड पूरा हुआ', en: 'Refund Processed' },
    bodies: [
      {
        en: 'Your refund has been successfully processed.',
        hi: 'आपका रिफंड सफलतापूर्वक पूरा कर दिया गया है।',
      },
    ],
  },
  'kundli.order_status': {
    title: { hi: 'कुंडली ऑर्डर अपडेट', en: 'Kundli Order Updated' },
    bodies: [
      {
        en: 'Your Kundli order payment has been received.',
        hi: 'आपके कुंडली ऑर्डर का भुगतान प्राप्त हो गया है।',
      },
      {
        en: 'Your Kundli order is now being prepared.',
        hi: 'आपका कुंडली ऑर्डर अब तैयार किया जा रहा है।',
      },
      {
        en: 'Your Kundli is ready for review.',
        hi: 'आपकी कुंडली समीक्षा के लिए तैयार है।',
      },
      {
        en: 'Your Kundli order confirmation has been recorded.',
        hi: 'आपके कुंडली ऑर्डर की पुष्टि दर्ज कर ली गई है।',
      },
      {
        en: 'Your Kundli order has been completed.',
        hi: 'आपका कुंडली ऑर्डर पूरा हो गया है।',
      },
      {
        en: 'Your Kundli order has been cancelled.',
        hi: 'आपका कुंडली ऑर्डर रद्द कर दिया गया है।',
      },
      {
        en: 'Your Kundli order has been flagged as disputed.',
        hi: 'आपका कुंडली ऑर्डर विवादित के रूप में चिह्नित किया गया है।',
      },
    ],
  },

  // ---------------------------------------------------------------------------
  // Pandit lifecycle (migration 086). Every body below is the exact English
  // string the producer writes; variable parts are marked as prefixes so the
  // Hindi translation keeps the entity name / amount / reason verbatim.
  // ---------------------------------------------------------------------------
  'pandit.application_approved': {
    title: { hi: 'आवेदन स्वीकृत', en: 'Application Approved' },
    bodies: [
      {
        en: 'Congratulations! Your Pandit application has been approved.',
        hi: 'बधाई हो! आपका पंडित आवेदन स्वीकृत हो गया है।',
      },
    ],
  },
  'pandit.application_rejected': {
    // Producer form: 'Your Pandit application was not approved. Reason: <reason>'
    // The admin-authored reason stays in its original language.
    title: { hi: 'आवेदन स्वीकृत नहीं हुआ', en: 'Application Not Approved' },
    bodies: [
      {
        en: 'Your Pandit application was not approved. Reason: ',
        hi: 'आपका पंडित आवेदन स्वीकृत नहीं हुआ। कारण: ',
        prefix: true,
      },
    ],
  },
  'pandit.documents_action_required': {
    title: { hi: 'दस्तावेज़ पर कार्रवाई आवश्यक', en: 'Document Action Required' },
    bodies: [
      {
        en: 'One of your submitted documents needs attention. Please review and upload it again.',
        hi: 'आपके द्वारा जमा किए गए एक दस्तावेज़ पर ध्यान देने की आवश्यकता है। कृपया उसे जाँचकर फिर से अपलोड करें।',
      },
    ],
  },
  'pandit.bank_verified': {
    title: { hi: 'बैंक खाता सत्यापित', en: 'Bank Account Verified' },
    bodies: [
      {
        en: 'Your payout bank account has been verified. You can now receive payouts.',
        hi: 'आपका भुगतान बैंक खाता सत्यापित हो गया है। अब आप भुगतान प्राप्त कर सकते हैं।',
      },
    ],
  },
  'pandit.bank_rejected': {
    title: { hi: 'बैंक सत्यापन विफल', en: 'Bank Verification Failed' },
    bodies: [
      {
        en: 'Your payout bank account could not be verified. Please update your bank details and try again.',
        hi: 'आपका भुगतान बैंक खाता सत्यापित नहीं हो सका। कृपया अपने बैंक विवरण अपडेट करके फिर से प्रयास करें।',
      },
    ],
  },
  'pandit.temple_approved': {
    // Producer form: 'Temple association approved: <temple name>.'
    title: { hi: 'मंदिर संबंध स्वीकृत', en: 'Temple Association Approved' },
    bodies: [
      {
        en: 'Temple association approved: ',
        hi: 'मंदिर संबंध स्वीकृत: ',
        prefix: true,
      },
    ],
  },
  'pandit.temple_rejected': {
    // Producer form: 'Temple association not approved: <temple name>.'
    title: { hi: 'मंदिर संबंध अस्वीकृत', en: 'Temple Association Not Approved' },
    bodies: [
      {
        en: 'Temple association not approved: ',
        hi: 'मंदिर संबंध स्वीकृत नहीं हुआ: ',
        prefix: true,
      },
    ],
  },
  'pandit.account_suspended': {
    title: { hi: 'खाता निलंबित', en: 'Account Suspended' },
    bodies: [
      {
        en: 'Your Pandit account has been suspended. Please contact Kashi Veda support for details.',
        hi: 'आपका पंडित खाता निलंबित कर दिया गया है। विवरण के लिए कृपया काशी वेद सहायता से संपर्क करें।',
      },
    ],
  },
  'pandit.account_reactivated': {
    title: { hi: 'खाता पुनः सक्रिय', en: 'Account Reactivated' },
    bodies: [
      {
        en: 'Your Pandit account has been reactivated. You can receive bookings again.',
        hi: 'आपका पंडित खाता पुनः सक्रिय कर दिया गया है। अब आप बुकिंग प्राप्त कर सकते हैं।',
      },
    ],
  },
  'kundli.assigned': {
    title: { hi: 'नया कुंडली ऑर्डर', en: 'New Kundli Assigned' },
    bodies: [
      {
        en: 'A new Kundli order has been assigned to you. Open your Kundli queue to review it.',
        hi: 'आपको एक नया कुंडली ऑर्डर सौंपा गया है। समीक्षा के लिए अपनी कुंडली सूची खोलें।',
      },
    ],
  },
  'pandit.payout_paid': {
    // Producer form: 'Your payout has been marked as paid: ₹<amount>'
    title: { hi: 'भुगतान दर्ज हुआ', en: 'Payout Marked Paid' },
    bodies: [
      {
        en: 'Your payout has been marked as paid: ₹',
        hi: 'आपका भुगतान सफलतापूर्वक दर्ज किया गया: ₹',
        prefix: true,
      },
    ],
  },
  'pandit.review_received': {
    title: { hi: 'नई ग्राहक समीक्षा', en: 'New Customer Review' },
    bodies: [
      {
        en: 'You received a new customer review. Open your profile to read it.',
        hi: 'आपको एक नई ग्राहक समीक्षा मिली है। पढ़ने के लिए अपनी प्रोफ़ाइल खोलें।',
      },
    ],
  },
};

export interface LocalizableNotification {
  type: string;
  title: string | null;
  body: string | null;
}

export interface LocalizedNotificationText {
  title: string | null;
  body: string | null;
}

/**
 * Returns the text to render for a notification.
 *
 * English (and any non-Hindi language) always uses the stored values, which the
 * producers write in English. Hindi uses the localized copy when the type and
 * body variant are known, and otherwise falls back to the stored text so no
 * notification can render blank.
 */
export function localizeNotification(
  notification: LocalizableNotification,
  language: Language,
): LocalizedNotificationText {
  const stored: LocalizedNotificationText = {
    title: notification.title,
    body: notification.body,
  };

  if (language !== 'hi') return stored;

  // Own-property check, not a truthiness check: a stored type such as
  // "constructor" would otherwise resolve to a prototype member and crash.
  if (!Object.prototype.hasOwnProperty.call(NOTIFICATION_COPY, notification.type)) {
    return stored;
  }
  const copy = NOTIFICATION_COPY[notification.type as NotificationType]!;

  let body = notification.body;
  if (body) {
    const variant = copy.bodies.find((candidate) =>
      candidate.prefix ? body!.startsWith(candidate.en) : body === candidate.en,
    );
    if (variant) {
      body = variant.prefix
        ? variant.hi + body.slice(variant.en.length)
        : variant.hi;
    }
  }

  return {
    title: copy.title.hi,
    body,
  };
}
