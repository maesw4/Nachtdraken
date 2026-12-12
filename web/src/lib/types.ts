export interface Product {
  id: string; slug: string; name: string; description: string;
  categoryId: string | null; categorySlug: string | null; categoryName: string | null;
  priceCents: number; effectivePriceCents: number; promo: boolean; promoEndsAt: string | null; discountPercent: number;
  depositCents: number; unitLabel: string; unitPriceLabel: string; points: number; imageUrl: string | null;
  imageCredit: string | null; imageSourceUrl: string | null; imageLicense: string | null;
  available: boolean; unavailableReason: string | null; lowStock: number | null; maxQty: number;
  stockStatus?: 'op_voorraad' | 'bijna_uitverkocht' | 'uitverkocht' | 'niet_beschikbaar';
  ageRestricted: boolean; isBundle: boolean; isNew: boolean; featured: boolean; tags: string[];
}

export interface CartLine {
  productId: string; slug: string; name: string; imageUrl: string | null; unitLabel: string; qty: number;
  unitPriceCents: number; originalPriceCents: number; depositCents: number; lineTotalCents: number;
  pointsEach: number; ageRestricted: boolean; issue: string | null; maxQty: number | null;
}

export interface Totals {
  lines: CartLine[]; itemsTotalCents: number; originalItemsTotalCents: number; productSavingsCents: number; depositTotalCents: number;
  code: { id: string; code: string; kind: string; description: string } | null; codeDiscountCents: number; codeError: string | null;
  reward: { id: string; name: string; pointsCost: number } | null; rewardDiscountCents: number; rewardError: string | null;
  deliveryFeeCents: number; freeDeliveryFromCents: number; amountToFreeDeliveryCents: number; minOrderCents: number; belowMinimum: boolean;
  totalCents: number; pointsToEarn: number; containsAgeRestricted: boolean; hasIssues: boolean;
}

export interface CartResponse { totals: Totals; code: string | null; rewardId: string | null }

export interface DayHours { day: number; open: string; close: string; closed: boolean }
export interface Config {
  store: { name: string; tagline: string; phone: string; whatsapp: string; email: string; street: string; postcode: string; city: string; kvk: string; btw: string };
  hours: { days: DayHours[]; lastOrderMinutesBeforeClose: number };
  opening: { open: boolean; closesAt: string | null; nextOpen: { day: number; time: string } | null };
  delivery: { freeDeliveryFromCents: number; zones: { name: string; max_distance_m: number; fee_cents: number; min_order_cents: number; eta_minutes: number }[] };
  loyalty: { enabled: boolean; welcomePoints: number; awardOn?: 'paid' | 'delivered'; rewards: { id: string; name: string; points_cost: number; discount_cents: number }[] };
  homepage: { heroTitle: string; heroSubtitle: string; announcement: string };
  alcoholSalesEnabled: boolean;
  payments: { provider: 'mollie' | 'test' | null; methods: string[] };
  categories: { id: string; slug: string; name: string; color: string; image_url: string | null; restriction: string | null }[];
}

export interface Me {
  id: string; email: string; name: string; role: 'customer' | 'staff' | 'admin'; emailVerified: boolean;
  phone: string; birthDate: string | null; pointsBalance: number; marketingConsent: boolean;
  theme: 'dark' | 'light' | null;
}

export interface Coverage {
  found: boolean; deliverable?: boolean; message: string; distanceM?: number;
  zone?: { name: string; fee_cents: number; min_order_cents: number; eta_minutes: number } | null;
  address?: { postcode: string; houseNumber?: string; addition?: string; street?: string; city: string };
}
