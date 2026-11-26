import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { motion } from 'motion/react';
import { springs, useIsReducedMotion } from '../../design/motion';
import { Button } from '../../ui/Button';
import { PageHeader } from '../../ui/PageHeader';
import { Pressable } from '../../ui/Pressable';
import { cn } from '../../ui/cn';
import { SentShares, SharesInbox } from './SharesInbox';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

type Tab = 'received' | 'sent';
const TABS: readonly Tab[] = ['received', 'sent'];
const TAB_LABEL: Record<Tab, string> = { received: 'Received', sent: 'Sent' };

/** Same underline tabs as the Stats page. */
function Tabs({ value, onChange }: { value: Tab; onChange: (t: Tab) => void }) {
  const reduce = useIsReducedMotion();
  return (
    <div role="tablist" aria-label="Shares" className="flex gap-1">
      {TABS.map((t) => {
        const on = t === value;
        return (
          <Pressable
            key={t}
            role="tab"
            id={`shares-tab-${t}`}
            aria-selected={on}
            aria-controls="shares-tabpanel"
            pressScale={0.96}
            onClick={() => onChange(t)}
            className={cn('relative min-h-11 shrink-0 px-3 text-sub font-bold transition-colors', on ? 'text-fg' : 'text-fg-3 hover:text-fg-2')}
          >
            {TAB_LABEL[t]}
            {on && (
              <motion.span
                layoutId="shares-tab-underline"
                className="absolute inset-x-3 bottom-1 h-0.5 rounded-full bg-accent"
                transition={reduce ? { duration: 0 } : springs.snappy}
              />
            )}
          </Pressable>
        );
      })}
    </div>
  );
}

function notificationPermission(): NotificationPermission | null {
  return typeof Notification === 'undefined' ? null : Notification.permission;
}

/** Asks for system notifications; hidden when unsupported or already answered. */
function NotificationsButton() {
  const [permission, setPermission] = useState(notificationPermission);
  if (permission !== 'default') return null;
  const ask = () => {
    void Notification.requestPermission().then(setPermission, () => setPermission(notificationPermission()));
  };
  return (
    <Button size="sm" variant="secondary" onClick={ask}>
      Turn on notifications
    </Button>
  );
}

/** /shares (?tab=sent for the Sent list) */
export function SharesPage() {
  useDocumentTitle('Shares');
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'sent' ? 'sent' : 'received';
  const pick = (t: Tab) => setParams(t === 'sent' ? { tab: 'sent' } : {}, { replace: true });
  return (
    <div className="pb-8">
      <div className="px-4 pt-[calc(var(--safe-top)+8px)] lg:px-8 lg:pt-8">
        <PageHeader title="Shares" actions={<NotificationsButton />} />
        <Tabs value={tab} onChange={pick} />
      </div>
      <div role="tabpanel" id="shares-tabpanel" aria-labelledby={`shares-tab-${tab}`}>
        {tab === 'sent' ? <SentShares /> : <SharesInbox />}
      </div>
    </div>
  );
}
