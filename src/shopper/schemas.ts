import { z } from "zod";

export const ProductSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.string().min(1),
  priceUsd: z.number().nonnegative(),
  rating: z.number().min(0).max(5),
  stock: z.number().int().nonnegative(),
  sizes: z.array(z.string()).default([]),
  colors: z.array(z.string()).default([]),
  attributes: z.record(z.string(), z.string()).default({}),
});
export type Product = z.infer<typeof ProductSchema>;

export const CartItemSchema = z.object({
  productId: z.string().min(1),
  name: z.string(),
  quantity: z.number().int().positive(),
  unitPriceUsd: z.number().nonnegative(),
  size: z.string().optional(),
});
export type CartItem = z.infer<typeof CartItemSchema>;

export const CartSchema = z.object({
  items: z.array(CartItemSchema),
  subtotalUsd: z.number().nonnegative(),
  itemCount: z.number().int().nonnegative(),
});
export type Cart = z.infer<typeof CartSchema>;

export const SearchInput = z.object({
  query: z.string().min(1).max(200),
  category: z.string().max(60).optional(),
  maxPriceUsd: z.number().positive().optional(),
  minRating: z.number().min(0).max(5).optional(),
  size: z.string().max(20).optional(),
  inStockOnly: z.boolean().default(true),
  limit: z.number().int().min(1).max(20).default(8),
});
export const GetProductInput = z.object({ productId: z.string().min(1) });
export const CompareInput = z.object({
  productIds: z.array(z.string().min(1)).min(2).max(5),
});
export const AddToCartInput = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().min(1).max(10).default(1),
  size: z.string().max(20).optional(),
  // Retry safety: same key + same payload replays verified result, never double-adds.
  idempotencyKey: z.string().min(1).max(128).optional(),
});
export const GetCartInput = z.object({});
export const RemoveFromCartInput = z.object({ productId: z.string().min(1) });
export const PrepareCheckoutInput = z.object({});

const ok = <T extends z.ZodTypeAny>(data: T) =>
  z.object({ ok: z.literal(true), data });
export const ToolErrorOutput = z.object({
  ok: z.literal(false),
  error: z.object({
    category: z.string(),
    message: z.string(),
    retryable: z.boolean(),
  }),
});
export const SearchData = z.object({ products: z.array(ProductSchema) });
export const GetProductData = z.object({ product: ProductSchema });
export const CompareData = z.object({
  products: z.array(ProductSchema),
  cheapestId: z.string(),
  highestRatedId: z.string(),
});
export const CartData = z.object({
  cart: CartSchema,
  verified: z.boolean(),
  verification: z.string(),
});
export const CheckoutData = z.object({
  cart: CartSchema,
  status: z.literal("approval_required"),
  message: z.string(),
});
export const SearchOutput = z.union([ok(SearchData), ToolErrorOutput]);
export const GetProductOutput = z.union([ok(GetProductData), ToolErrorOutput]);
export const CompareOutput = z.union([ok(CompareData), ToolErrorOutput]);
export const CartOutput = z.union([ok(CartData), ToolErrorOutput]);
export const CheckoutOutput = z.union([ok(CheckoutData), ToolErrorOutput]);

export class ShopperError extends Error {
  category: string; retryable: boolean;
  constructor(category: string, message: string, retryable = false) {
    super(message); this.name = "ShopperError";
    this.category = category; this.retryable = retryable;
  }
}
