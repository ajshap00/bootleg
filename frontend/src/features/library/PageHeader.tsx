import { useNavigate } from 'react-router';
import { IconButton } from '../../ui/IconButton';

/** Pushed-page header: filled back circle (as on detail pages) above a large title. Page supplies the gutter. */
export function PageHeader({ title }: { title: string }) {
  const navigate = useNavigate();
  return (
    <header className="mb-4 lg:mb-6">
      <IconButton
        icon="chevron-left"
        label="Back"
        variant="filled"
        className="bg-black/35 lg:hidden"
        onClick={() => void navigate(-1)}
      />
      <h1 className="mt-2 text-display font-extrabold text-fg lg:mt-0">{title}</h1>
    </header>
  );
}
