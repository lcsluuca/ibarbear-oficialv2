export const DEMO_IMAGES = {
  studioCover: '/src/assets/images/studio_interior_cover_1797610172843.jpg',
  studioDetail: '/src/assets/images/studio_detail_gallery_1797610172849.jpg',
  barberLucas: '/src/assets/images/barber_portrait_lucas_1797610173443.jpg',
  barberRafael: '/src/assets/images/barber_portrait_rafael_1797610174326.jpg',
  barberMateus: '/src/assets/images/barber_portrait_mateus_1797610173230.jpg',
  productCollection: '/src/assets/images/product_pomade_studio_1797610173335.jpg',
  fadeCloseup: '/src/assets/images/hero_fade_closeup_1797889259839.jpg',
  barberWorking: '/src/assets/images/hero_barber_working_1797889260255.jpg',
  toolsDetail: '/src/assets/images/hero_tools_detail_1797889259399.jpg',
  mirrorClient: '/src/assets/images/hero_mirror_client_1797889262605.jpg',
  beardRitual: '/src/assets/images/service_beard_ritual_1797889262809.jpg',
  hairTreatment: '/src/assets/images/service_hair_treatment_1797889261565.jpg',
} as const;

export function getServiceVisual(name: string, category: string): string {
  const key = `${name} ${category}`.toLowerCase();
  if (key.includes('combo') || key.includes('completo')) return DEMO_IMAGES.barberWorking;
  if (key.includes('barba') || key.includes('barboterapia')) return DEMO_IMAGES.beardRitual;
  if (key.includes('tratamento') || key.includes('hidrata') || key.includes('spa') || key.includes('detox')) {
    return DEMO_IMAGES.hairTreatment;
  }
  if (key.includes('pezinho') || key.includes('acabamento') || key.includes('sobrancelha')) {
    return DEMO_IMAGES.toolsDetail;
  }
  if (key.includes('tesoura') || key.includes('clássico') || key.includes('social')) {
    return DEMO_IMAGES.mirrorClient;
  }
  return DEMO_IMAGES.fadeCloseup;
}

export function getPortfolioByBarberIndex(idx: number): string[] {
  const pools = [
    [DEMO_IMAGES.fadeCloseup, DEMO_IMAGES.barberWorking, DEMO_IMAGES.mirrorClient],
    [DEMO_IMAGES.mirrorClient, DEMO_IMAGES.toolsDetail, DEMO_IMAGES.studioDetail],
    [DEMO_IMAGES.beardRitual, DEMO_IMAGES.fadeCloseup, DEMO_IMAGES.hairTreatment],
  ];
  return pools[idx % pools.length];
}

export function sanitizeImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/src/assets/') || trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return null;
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function sanitizeExternalHref(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function buildWhatsappUrl(phone: string, message: string): string {
  const digits = phone.replace(/\D/g, '');
  const normalized = digits.startsWith('55') ? digits : digits.length >= 10 ? `55${digits}` : digits;
  const encoded = encodeURIComponent(message);
  return `https://wa.me/${normalized}?text=${encoded}`;
}

export function buildInstagramUrl(handle: string): string | null {
  const clean = handle.trim().replace(/^@/, '').replace(/[^a-zA-Z0-9._]/g, '');
  if (!clean) return null;
  return `https://instagram.com/${clean}`;
}
