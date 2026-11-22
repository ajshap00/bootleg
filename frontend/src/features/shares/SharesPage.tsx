import { useNavigate } from 'react-router';
import { IconButton } from '../../ui/IconButton';
import { SharesInbox } from './SharesInbox';

/** /shares */
export function SharesPage() {
  const navigate = useNavigate();
  return (
    <div className="pb-8">
      <div className="flex items-center gap-1 px-2 pt-[calc(var(--safe-top)+8px)] pb-2 lg:px-8 lg:pt-8">
        <IconButton icon="chevron-left" label="Back" className="lg:hidden" onClick={() => void navigate(-1)} />
        <h1 className="text-display font-extrabold text-fg">Shared with you</h1>
      </div>
      <SharesInbox />
    </div>
  );
}
