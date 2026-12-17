import { useEffect } from 'react';
import { saveVisitToSheets } from '../lib/sheets';

export function UtmTracker() {
  useEffect(() => {
    if (sessionStorage.getItem('visit_registered')) return;

    const trackVisit = async () => {
      try {
        const searchParams = new URLSearchParams(window.location.search);
        await saveVisitToSheets({
          utm_source: searchParams.get('utm_source') || 'direto',
          utm_medium: searchParams.get('utm_medium') || '',
          utm_campaign: searchParams.get('utm_campaign') || '',
          utm_content: searchParams.get('utm_content') || '',
          utm_term: searchParams.get('utm_term') || '',
          referrer: document.referrer || '',
          full_url: window.location.href,
          user_agent: navigator.userAgent || '',
        });
        sessionStorage.setItem('visit_registered', 'true');
      } catch (err) {
        console.error('Falha ao registrar visita:', err);
      }
    };

    trackVisit();
  }, []);

  return null;
}
