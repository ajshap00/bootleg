import { PageHeader } from '../../ui/PageHeader';
import { SharesInbox } from './SharesInbox';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

/** /shares */
export function SharesPage() {
  useDocumentTitle('Shared with you');
  return (
    <div className="pb-8">
      <div className="px-4 pt-[calc(var(--safe-top)+8px)] lg:px-8 lg:pt-8">
        <PageHeader title="Shared with you" />
      </div>
      <SharesInbox />
    </div>
  );
}
