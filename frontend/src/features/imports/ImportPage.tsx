import { useNavigate } from 'react-router';
import { IconButton } from '../../ui/IconButton';
import { toast } from '../../ui/toast';
import { useImportStore } from './importStore';
import { ReviewScreen } from './ReviewScreen';
import { SpotifyHistoryCard } from './SpotifyHistoryCard';
import { SpotifyImportCard } from './SpotifyImportCard';
import { YoutubeImportCard } from './YoutubeImportCard';

/** /import */
export function ImportPage() {
  const navigate = useNavigate();
  const preview = useImportStore((s) => s.preview);

  if (preview) {
    const onBack = () => {
      const { decisions, name, clear, restore } = useImportStore.getState();
      const snapshot = { preview, decisions, name };
      clear();
      if (Object.keys(decisions).length > 0) {
        toast('Review discarded', { action: { label: 'Undo', onClick: () => restore(snapshot) } });
      }
    };
    return <ReviewScreen preview={preview} onBack={onBack} />;
  }

  return (
    <div className="pb-8">
      <div className="flex items-center gap-1 px-2 pt-[calc(var(--safe-top)+8px)] pb-2 lg:px-8 lg:pt-8">
        <IconButton icon="chevron-left" label="Back" className="lg:hidden" onClick={() => void navigate(-1)} />
        <h1 className="text-display font-extrabold text-fg">Import</h1>
      </div>
      <div className="grid gap-4 px-4 pt-2 lg:max-w-5xl lg:grid-cols-2 lg:px-8">
        <YoutubeImportCard />
        <SpotifyImportCard />
        <SpotifyHistoryCard />
      </div>
    </div>
  );
}
