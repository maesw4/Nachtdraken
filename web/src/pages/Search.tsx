import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useConfig, useTitle } from '../lib/store';
import { SearchBox } from '../components/Layout';
import { OccasionTiles, type CollectionTile } from '../components/Merch';
import { Icon } from '../components/ui';

/** Search tab of the mobile app bar: search field, categories and occasions in one place. */
export default function SearchPage() {
  useTitle('Zoeken');
  const { data: cfg } = useConfig();
  const home = useQuery({ queryKey: ['home', 'collections'], queryFn: () => api.get<{ collections?: CollectionTile[] }>('/home'), staleTime: 60_000 });
  return (
    <div className="container-x pt-5">
      <h1 className="text-2xl font-extrabold mb-3">Waar heb je zin in?</h1>
      <SearchBox autoFocus />
      <h2 className="mt-7 mb-3 text-lg font-extrabold">Categorieën</h2>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
        {cfg?.categories.map((c) => (
          <Link key={c.slug} to={`/winkel/${c.slug}`} className="cat-tile relative flex h-[72px] items-center overflow-hidden rounded-2xl px-3 pr-[72px] font-bold leading-tight" style={{ ['--cat' as string]: c.color }}>
            {c.name}
            {c.image_url && <img src={c.image_url} alt="" loading="lazy" className="cat-foto absolute -bottom-1 right-0 h-[90%] w-[68px] object-contain object-bottom" />}
          </Link>
        ))}
        <Link to="/winkel" className="flex h-[72px] items-center gap-2 rounded-2xl border-2 border-dashed border-lijn px-3 font-bold hover:border-vuur hover:text-vuur"><Icon.Grid size={20} /> Alle producten</Link>
      </div>
      {!!home.data?.collections?.length && <>
        <h2 className="mt-8 mb-3 text-lg font-extrabold">Voor elk moment</h2>
        <OccasionTiles items={home.data.collections} />
      </>}
    </div>
  );
}
