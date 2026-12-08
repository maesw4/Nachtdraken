// validate-delivery-area — "Bezorgen we bij jou?" check. Addresses are verified against the Dutch national address
// register (PDOK Locatieserver); the distance to the shop decides the delivery zone. Postcode rules (block/allow) apply.
//   POST /validate-delivery-area   { postcode, houseNumber?, addition? }  or  { lat, lng } (browser location)
import { z } from 'zod';
import { badRequest, HttpError } from '../_shared/errors.ts';
import { body, clientIp, createApp, rateLimit, serve } from '../_shared/http.ts';
import { coverageFor, GeocoderUnavailable, lookupAddress, lookupPostcode, reverseGeocode } from '../_shared/delivery.ts';

const app = createApp('validate-delivery-area');

const schema = z.object({
  postcode: z.string().max(10).optional(), houseNumber: z.string().max(10).optional(), addition: z.string().max(10).optional(),
  lat: z.number().min(50).max(54).optional(), lng: z.number().min(3).max(8).optional(),
});

app.post('/', async (c) => {
  await rateLimit(`delivery:${clientIp(c)}`, 60, 300);
  const b = await body(c, schema);
  try {
    if (b.lat != null && b.lng != null) {
      const addr = await reverseGeocode(b.lat, b.lng);
      if (!addr) return c.json({ found: false, message: 'We konden geen adres vinden op jouw locatie. Vul je postcode in.' });
      return c.json({ found: true, address: addr, ...(await coverageFor(addr, addr.postcode)) });
    }
    if (b.postcode && b.houseNumber) {
      const addr = await lookupAddress(b.postcode, b.houseNumber, b.addition ?? '');
      if (!addr) return c.json({ found: false, message: 'Dit adres kunnen we niet vinden. Controleer je postcode en huisnummer.' });
      return c.json({ found: true, address: addr, ...(await coverageFor(addr, addr.postcode)) });
    }
    if (b.postcode) {
      const pc = await lookupPostcode(b.postcode);
      if (!pc) return c.json({ found: false, message: 'Deze postcode bestaat niet. Controleer je invoer.' });
      return c.json({ found: true, address: { postcode: pc.postcode, city: pc.city }, ...(await coverageFor(pc, pc.postcode)) });
    }
    throw badRequest('Vul je postcode in.');
  } catch (e) {
    if (e instanceof GeocoderUnavailable) throw new HttpError(503, e.message, 'geocoder');
    throw e;
  }
});

export default serve(app);
