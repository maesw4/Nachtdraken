import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from './ui';

export interface MerchImage { name: string; slug: string; imageUrl: string | null }
export interface Banner {
  id: string; eyebrow?: string; title: string; subtitle: string; cta_label: string; cta_href: string;
  image_url: string | null; theme: string; products?: MerchImage[];
}
export interface CollectionTile { id: string; slug: string; title: string; subtitle: string; color: string; imageUrl: string | null; images: MerchImage[]; count: number }

// Campaign colours. Banners are coloured "posters" that look the same in light and dark mode.
const THEMES: Record<string, { bg: string; fg: string; sub: string; cta: string; glow: string }> = {
  vuur: { bg: '#FF5A1F', fg: '#FFFFFF', sub: 'rgb(255 255 255 / .86)', cta: 'bg-white text-[#12122b]', glow: 'rgb(255 216 77 / .55)' },
  paars: { bg: '#4B2FC4', fg: '#FFFFFF', sub: 'rgb(255 255 255 / .82)', cta: 'bg-[#FFD84D] text-[#12122b]', glow: 'rgb(255 120 220 / .45)' },
  lucht: { bg: '#A9D8FF', fg: '#12122B', sub: 'rgb(18 18 43 / .75)', cta: 'bg-[#12122b] text-white', glow: 'rgb(255 255 255 / .8)' },
  mint: { bg: '#A6EDBE', fg: '#12122B', sub: 'rgb(18 18 43 / .75)', cta: 'bg-[#12122b] text-white', glow: 'rgb(255 255 255 / .8)' },
  gloed: { bg: '#FFD84D', fg: '#12122B', sub: 'rgb(18 18 43 / .75)', cta: 'bg-[#12122b] text-white', glow: 'rgb(255 255 255 / .75)' },
  bes: { bg: '#FF8DB0', fg: '#12122B', sub: 'rgb(18 18 43 / .75)', cta: 'bg-[#12122b] text-white', glow: 'rgb(255 255 255 / .7)' },
  nacht: { bg: '#1E1E48', fg: '#FFFFFF', sub: 'rgb(255 255 255 / .75)', cta: 'bg-[#FF5A1F] text-white', glow: 'rgb(255 90 31 / .45)' },
  maan: { bg: '#F4F1EA', fg: '#12122B', sub: 'rgb(18 18 43 / .7)', cta: 'bg-[#FF5A1F] text-white', glow: 'rgb(255 255 255 / .9)' },
};

/** Up to four cut-out packshots arranged like a shop-window display. */
function Composition({ images, glow }: { images: MerchImage[]; glow: string }) {
  const pos = [
    'left-[6%] bottom-[4%] h-[78%] -rotate-[8deg] z-10',
    'left-[34%] bottom-[10%] h-[92%] rotate-[3deg] z-20',
    'right-[2%] bottom-[2%] h-[72%] rotate-[10deg] z-10',
    'left-[24%] -bottom-[6%] h-[46%] -rotate-[4deg] z-30',
  ];
  return (
    <div className="absolute inset-y-0 right-0 w-[52%] sm:w-[50%]" aria-hidden>
      <div className="absolute left-1/2 top-1/2 size-[85%] -translate-x-1/2 -translate-y-1/2 rounded-full blur-2xl" style={{ background: glow }} />
      {images.slice(0, 4).map((im, i) => im.imageUrl && (
        <img key={im.slug} src={im.imageUrl} alt="" draggable={false} loading={i < 2 ? 'eager' : 'lazy'} decoding="async"
          className={`banner-shot absolute w-auto max-w-[62%] object-contain ${pos[i]}`} />
      ))}
    </div>
  );
}

function BannerSlide({ b, first }: { b: Banner; first: boolean }) {
  const t = THEMES[b.theme] ?? THEMES.vuur!;
  const imgs = (b.products ?? []).filter((p) => p.imageUrl);
  const hasArt = !!b.image_url || imgs.length > 0;
  const Tag = first ? 'h2' : 'h3';
  return (
    <Link to={b.cta_href} className="group relative isolate block h-full overflow-hidden rounded-[28px]" style={{ background: t.bg, color: t.fg }}>
      {b.image_url
        ? <><img src={b.image_url} alt="" className="absolute inset-y-0 right-0 h-full w-[60%] object-cover" />
            <div className="absolute inset-0" style={{ background: `linear-gradient(90deg, ${t.bg} 40%, transparent 75%)` }} /></>
        : imgs.length > 0 && <Composition images={imgs} glow={t.glow} />}
      <div className={`relative z-40 flex h-full flex-col justify-center p-5 pr-0 sm:p-8 ${hasArt ? 'max-w-[56%] sm:max-w-[52%]' : ''}`}>
        {b.eyebrow && <span className="mb-2 w-fit rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider" style={{ background: 'rgb(255 255 255 / .22)' }}>{b.eyebrow}</span>}
        <Tag className="font-display text-[25px] leading-[1.02] font-extrabold sm:text-4xl lg:text-[42px]">{b.title}</Tag>
        {b.subtitle && <p className="mt-1.5 text-[13.5px] leading-snug sm:text-base line-clamp-2 sm:line-clamp-3" style={{ color: t.sub }}>{b.subtitle}</p>}
        {b.cta_label && (
          <span className={`mt-3.5 inline-flex h-10 w-fit items-center gap-1 whitespace-nowrap rounded-full px-4 text-[13.5px] font-bold shadow-sm sm:text-sm transition group-hover:gap-2.5 sm:h-11 sm:px-5 ${t.cta}`}>
            {b.cta_label} <Icon.Chevron size={16} />
          </span>
        )}
      </div>
    </Link>
  );
}

/** Swipeable campaign carousel: scroll-snap track, autoplay that pauses on interaction, dots and arrows. */
export function PromoCarousel({ banners, interval = 5500 }: { banners: Banner[]; interval?: number }) {
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const paused = useRef(false);
  const resumeAt = useRef(0);

  const go = useCallback((i: number, smooth = true) => {
    const el = track.current; if (!el) return;
    const slide = el.children[i] as HTMLElement | undefined; if (!slide) return;
    const pad = parseFloat(getComputedStyle(el).paddingLeft) || 0;
    el.scrollTo({ left: el.scrollLeft + slide.getBoundingClientRect().left - el.getBoundingClientRect().left - pad, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  // Which slide is mostly in view
  useEffect(() => {
    const el = track.current; if (!el) return;
    const onScroll = () => {
      const kids = [...el.children] as HTMLElement[];
      const left = el.getBoundingClientRect().left + (parseFloat(getComputedStyle(el).paddingLeft) || 0);
      let best = 0; let dist = Infinity;
      kids.forEach((k, i) => { const d = Math.abs(k.getBoundingClientRect().left - left); if (d < dist) { dist = d; best = i; } });
      // At the far end the last slides can't reach the left edge: count the last one as active.
      if (el.scrollLeft + el.clientWidth >= el.scrollWidth - 4) best = kids.length - 1;
      setActive(best);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [banners.length]);

  // Autoplay (skipped for people who prefer reduced motion)
  useEffect(() => {
    if (banners.length < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const id = window.setInterval(() => {
      if (paused.current || Date.now() < resumeAt.current || document.hidden) return;
      const el = track.current; if (!el) return;
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 8;
      go(atEnd ? 0 : (active + 1) % banners.length);
    }, interval);
    return () => window.clearInterval(id);
  }, [active, banners.length, interval, go]);

  const touched = () => { resumeAt.current = Date.now() + 12_000; };
  if (!banners.length) return null;
  return (
    <section aria-roledescription="carrousel" aria-label="Acties en inspiratie" className="relative"
      onMouseEnter={() => { paused.current = true; }} onMouseLeave={() => { paused.current = false; }}
      onFocusCapture={() => { paused.current = true; }} onBlurCapture={() => { paused.current = false; }}>
      <div ref={track} onPointerDown={touched} onWheel={touched}
        className="no-scrollbar -mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-px-4 px-4 sm:-mx-6 sm:scroll-px-6 sm:px-6">
        {banners.map((b, i) => (
          <div key={b.id} role="group" aria-roledescription="slide" aria-label={`${i + 1} van ${banners.length}`}
            className="h-[248px] w-[88%] shrink-0 snap-start sm:h-[300px] sm:w-[72%] lg:h-[320px] lg:w-[calc(50%-6px)]">
            <BannerSlide b={b} first={i === 0} />
          </div>
        ))}
      </div>
      {banners.length > 1 && (
        <div className="mt-3 flex items-center justify-center gap-3">
          <button type="button" className="hidden sm:grid size-9 place-items-center rounded-full bg-kaart border border-lijn hover:border-inkt" aria-label="Vorige"
            onClick={() => { touched(); go(Math.max(0, active - 1)); }}><Icon.Back size={18} /></button>
          <div className="flex items-center gap-1.5">
            {banners.map((b, i) => (
              <button key={b.id} type="button" aria-label={`Ga naar ${b.title}`} aria-current={i === active}
                onClick={() => { touched(); go(i); }}
                className={`h-2 rounded-full transition-all ${i === active ? 'w-6 bg-vuur' : 'w-2 bg-lijn hover:bg-grijs'}`} />
            ))}
          </div>
          <button type="button" className="hidden sm:grid size-9 place-items-center rounded-full bg-kaart border border-lijn hover:border-inkt" aria-label="Volgende"
            onClick={() => { touched(); go(Math.min(banners.length - 1, active + 1)); }}><Icon.Chevron size={18} /></button>
        </div>
      )}
    </section>
  );
}

/** 2×2 packshot collage for a collection tile or header. */
export function Collage({ images, className = '' }: { images: MerchImage[]; className?: string }) {
  const shots = images.filter((i) => i.imageUrl).slice(0, 4);
  return (
    <div className={`grid grid-cols-2 gap-1 ${className}`} aria-hidden>
      {shots.map((im) => (
        <div key={im.slug} className="relative aspect-[6/5] rounded-xl bg-white/55 dark:bg-white/[.07]">
          <img src={im.imageUrl!} alt="" loading="lazy" decoding="async" className="banner-shot absolute inset-0 size-full object-contain p-[10%]" />
        </div>
      ))}
    </div>
  );
}

export function OccasionTiles({ items }: { items: CollectionTile[] }) {
  return (
    <div className="no-scrollbar -mx-4 overflow-x-auto snap-x scroll-px-4 sm:-mx-6 sm:scroll-px-6">
      <div className="flex gap-3 px-4 pb-1 sm:px-6">
        {items.map((k) => (
          <Link key={k.id} to={`/collectie/${k.slug}`} style={{ ['--cat' as string]: k.color }}
            className="cat-tile group flex w-[56%] min-w-[56%] snap-start flex-col overflow-hidden rounded-[22px] p-2.5 transition hover:-translate-y-0.5 sm:w-[240px] sm:min-w-[240px]">
            {k.imageUrl
              ? <div className="relative aspect-[4/3] overflow-hidden rounded-2xl"><img src={k.imageUrl} alt="" loading="lazy" className="size-full object-cover transition duration-300 group-hover:scale-105" /></div>
              : <Collage images={k.images} className="transition duration-300 group-hover:scale-[1.02]" />}
            <div className="px-1 pt-2.5 pb-0.5">
              <h3 className="font-display text-lg sm:text-xl font-extrabold leading-tight">{k.title}</h3>
              {k.subtitle && <p className="mt-0.5 text-[13px] opacity-75 line-clamp-2">{k.subtitle}</p>}
              <span className="mt-1.5 inline-flex items-center gap-1 text-[13px] font-bold">{k.count} producten <Icon.Chevron size={15} className="transition group-hover:translate-x-0.5" /></span>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
