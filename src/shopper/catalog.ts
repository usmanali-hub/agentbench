import { ProductSchema, type Product } from "./schemas.ts";

/**
 * Deterministic fixture catalog. Labelled fixture data, not a real store.
 * Prices/stock exist only here; the agent must cite tool results, never invent.
 */
const RAW: Product[] = [
  ["shoe-run-1","Velocity Runner","shoes",89.99,4.6,14,["8","9","10","11"],["black","blue"],{use:"running",weight:"280g"}],
  ["shoe-run-2","Trail Beast GTX","shoes",129.5,4.8,6,["9","10","11","12"],["grey"],{use:"trail running",waterproof:"yes"}],
  ["shoe-run-3","Budget Jogger","shoes",49.99,4.1,30,["7","8","9","10"],["white"],{use:"jogging"}],
  ["shoe-walk-1","Cloud Walker","shoes",74.0,4.5,0,["8","9","10"],["beige"],{use:"walking"}],
  ["shoe-court-1","Court Pro","shoes",110.0,4.4,9,["9","10","11"],["white","red"],{use:"tennis"}],
  ["bag-1","Metro Backpack 20L","bags",59.99,4.7,22,[],["black"],{capacity:"20L",laptop:"15in"}],
  ["bag-2","Travel Duffel 40L","bags",79.99,4.5,11,[],["navy"],{capacity:"40L"}],
  ["bag-3","Sling Pack","bags",34.99,4.2,40,[],["olive"],{capacity:"5L"}],
  ["head-1","QuietMax Headphones","audio",149.99,4.8,18,[],["black"],{anc:"yes",battery:"40h"}],
  ["head-2","Buds Air","audio",59.99,4.3,55,[],["white"],{anc:"no",battery:"24h"}],
  ["head-3","Studio Monitor Phones","audio",199.0,4.9,4,[],["black"],{anc:"no",battery:"wired"}],
  ["watch-1","Pulse Fit Watch","wearables",119.99,4.4,16,[],["black"],{gps:"yes",battery:"7d"}],
  ["watch-2","Chrono Steel","wearables",249.0,4.7,3,[],["silver"],{gps:"no"}],
  ["jacket-1","Rain Shell Jacket","clothing",99.99,4.6,12,["S","M","L","XL"],["yellow"],{waterproof:"yes"}],
  ["jacket-2","Down Puffer","clothing",159.99,4.8,8,["M","L","XL"],["black"],{insulation:"down"}],
  ["shirt-1","Merino Tee","clothing",39.99,4.5,60,["S","M","L","XL"],["grey","black"],{material:"merino"}],
  ["bottle-1","Steel Bottle 1L","outdoor",24.99,4.7,80,[],["steel"],{capacity:"1L",insulated:"yes"}],
  ["tent-1","Summit Tent 2P","outdoor",229.99,4.6,5,[],["orange"],{persons:"2",weight:"2.1kg"}],
  ["lamp-1","Desk Lamp LED","home",44.99,4.4,25,[],["white"],{dimmable:"yes"}],
  ["chair-1","Ergo Chair","home",299.99,4.7,7,[],["grey"],{adjustable:"yes"}],
  ["kb-1","Mech Keyboard 75","tech",89.99,4.6,20,[],["black"],{switches:"brown",layout:"75%"}],
  ["mouse-1","Precision Mouse","tech",49.99,4.5,35,[],["black"],{dpi:"16000"}],
  ["monitor-1","27in 4K Monitor","tech",349.99,4.8,6,[],["black"],{size:"27in",resolution:"4K"}],
  ["ssd-1","NVMe SSD 1TB","tech",79.99,4.7,45,[],["black"],{capacity:"1TB"}],
  ["coffee-1","Espresso Maker","home",179.99,4.5,9,[],["steel"],{pressure:"15bar"}],
  ["kettle-1","Gooseneck Kettle","home",54.99,4.6,28,[],["black"],{capacity:"0.9L"}],
  ["yoga-1","Pro Yoga Mat","fitness",39.99,4.4,50,[],["purple"],{thickness:"6mm"}],
  ["dumbbell-1","Adjustable Dumbbell","fitness",149.99,4.7,10,[],["black"],{maxWeight:"24kg"}],
  ["bike-1","City Bike Helmet","fitness",64.99,4.5,19,["M","L"],["white"],{certified:"yes"}],
  ["sunglass-1","Polarized Sunglasses","accessories",69.99,4.3,33,[],["black"],{polarized:"yes"}],
  ["wallet-1","Leather Wallet","accessories",44.99,4.6,27,[],["brown"],{material:"leather"}],
  ["perfume-1","Citrus Cologne 50ml","beauty",58.0,4.2,15,[],[],{size:"50ml"}],
  ["skincare-1","Vitamin C Serum","beauty",29.99,4.4,42,[],[],{size:"30ml"}],
  ["toy-1","Building Blocks 500","toys",39.99,4.8,38,[],[],{pieces:"500"}],
  ["book-1","Systems Design Primer","books",34.99,4.9,24,[],[],{pages:"320"}],
  ["book-2","Cooking Basics","books",24.99,4.5,31,[],[],{pages:"240"}],
].map(([id,name,category,priceUsd,rating,stock,sizes,colors,attributes]) =>
  ProductSchema.parse({id,name,category,priceUsd,rating,stock,sizes,colors,attributes}),
);

export class Catalog {
  #byId = new Map(RAW.map((p) => [p.id, p]));
  all(): Product[] { return [...RAW]; }
  get(id: string): Product | undefined { return this.#byId.get(id); }
  search(opts: {
    query: string; category?: string; maxPriceUsd?: number;
    minRating?: number; size?: string; inStockOnly?: boolean; limit?: number;
  }): Product[] {
    const terms = opts.query.toLowerCase().split(/\s+/).filter(Boolean);
    return RAW.filter((p) => {
      const synonyms = p.category === "audio" ? "headphones earbuds" : "";
      const hay = `${p.name} ${p.category} ${synonyms} ${Object.values(p.attributes).join(" ")}`.toLowerCase();
      if (!terms.some((t) => hay.includes(t.replace(/s$/, "")))) return false;
      if (opts.category && p.category !== opts.category.toLowerCase()) return false;
      if (opts.maxPriceUsd !== undefined && p.priceUsd > opts.maxPriceUsd) return false;
      if (opts.minRating !== undefined && p.rating < opts.minRating) return false;
      if (opts.size && p.sizes.length && !p.sizes.includes(opts.size)) return false;
      if (opts.inStockOnly !== false && p.stock <= 0) return false;
      return true;
    })
      .sort((a, b) => b.rating - a.rating || a.priceUsd - b.priceUsd)
      .slice(0, opts.limit ?? 8);
  }
}
