# KiranaSetu Firestore Security Specification

## Phase 0: Data Invariants & Access Matrix
1. **Per-Shop Strict Isolation (`shops/{shopId}`)**
   - Valid `shopId` values are lowercase alphanumeric/hyphen/underscore slugs (`^[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]$`, supporting both preset shops and custom Google Maps registered shops).
   - `shops/{shopId}` stores ONLY non-PII ownership, Google Maps shop coordinates/address, delivery radius, business hours, and configurable merchant UPI settings (`shopId`, `nameEn`, `ownerUid`, `deliveryRadiusKm`, `merchantUpiId`, `merchantUpiName`, `openingTime`, `closingTime`, `manualStatus`, `updatedAt`).
   - Once claimed by `ownerUid`, no other authenticated user can overwrite `ownerUid`, change `deliveryRadiusKm`, edit `shops/{shopId}/inventory/*`, read/write `shops/{shopId}/inventoryCosts/*`, or read/update orders for `shopId`.

2. **Public Inventory vs Private Cost Pricing**
   - `shops/{shopId}/inventory/{productId}` is publicly readable (`get`, `list`) so customers can browse live stock quantities and selling prices across neighborhood shops without forced login.
   - `shops/{shopId}/inventoryCosts/{productId}` is strictly private to `isShopOwner(shopId)` — neither customers nor other shop owners can read or write cost prices.
   - Customer stock decrement on COD checkout is permitted ONLY atomically in the same transaction as creating a brand-new COD `orders/{orderId}` owned by `request.auth.uid` for the same `shopId`, verified via `!exists(...) && existsAfter(...) && getAfter(...)`.

3. **Order Confidentiality & Payment State Machine (`orders/{orderId}` & `usedUtrs/{utrKey}`)**
   - Contains customer PII (`customerName`, `customerPhone`, `customerAddress`). Never publicly readable.
   - `get` (for non-existent idempotent ID checks or owned docs) & `list`: allowed ONLY if `resource.data.customerUid == request.auth.uid` OR `isShopOwner(resource.data.storeId)`.
   - `create`: allowed ONLY for signed-in users (`request.auth != null`) with `customerUid == request.auth.uid`, valid phone/address/totals, `createdAt == request.time && updatedAt == request.time`:
     - **COD (`'COD'` / `'Cash on Delivery'`)**: `paymentStatus == 'Pending'`, `status in ['Order Confirmed', 'Order Placed', 'New Order']`, `stockDeducted == true`.
     - **UPI (`'UPI'`)**: strictly `paymentStatus == 'Awaiting Verification'`, `status == 'Awaiting Payment Verification'`, `stockDeducted == false`, and an atomic `/usedUtrs/{utrNumber}` lock created in the same transaction. Customers can NEVER self-verify UPI payments.
   - `update`: allowed ONLY for `isShopOwner(existing().storeId)`, locked once `existing().status in ['Completed', 'Delivered', 'Cancelled', 'Payment Rejected']` (except marking Delivered COD cash as Paid), with `updatedAt == request.time`.
   - `delete`: forbidden (`false`) to preserve financial audit trail.

4. **Email/Password Role Isolation (`users/{uid}`)**
   - Stores each authenticated user's `uid`, `email`, `name`, immutable `role` (`'customer'` or `'owner'`), and optional contact details.
   - Strictly readable and writable ONLY by `request.auth.uid == uid`; `list` and `delete` are forbidden (`false`).
   - `role`, `uid`, and `createdAt` are strictly immutable on update (`incoming().role == existing().role`).
   - Only accounts with `users/{uid}.role == 'owner'` may register or claim a shop at `/shops/{shopId}`.

5. **Customer Saved Addresses & Coordinates (`customers/{uid}/addresses/{addressId}`)**
   - Strictly private PII (`houseNumber`, `streetName`, `area`, `landmark`, `city`, `pincode`, `formattedAddress`, `lat`, `lng`).
   - `get`, `list`, `create`, `update`, `delete` allowed ONLY when `request.auth.uid == uid` (and `list` explicitly asserts `resource.data.uid == request.auth.uid`).
   - `label` must be in `['Home', 'Work', 'Other']`, coordinates bounded (`-90 <= lat <= 90`, `-180 <= lng <= 180`), all strings size-bounded, `uid`/`id`/`createdAt` immutable on update, `updatedAt == request.time`.

## Dirty Dozen Attack Payloads (Must All Be Rejected)
1. Unauthenticated read of `/orders/{orderId}`, `/users/{uid}`, or `/customers/{uid}/addresses/{addressId}` -> DENIED
2. Unauthenticated read of `/shops/malgudi-angadi/inventoryCosts/toor-dal` -> DENIED
3. Rival Shop Owner B attempting to update `/shops/malgudi-angadi/inventory/toor-dal` -> DENIED
4. Rival Shop Owner B attempting to read `/shops/malgudi-angadi/inventoryCosts/toor-dal` -> DENIED
5. Rival Shop Owner B attempting to claim already-owned `/shops/malgudi-angadi` -> DENIED
6. Customer attempting to forge order with `customerUid != request.auth.uid` -> DENIED
7. Customer attempting to escalate their `/users/{uid}` role from `'customer'` to `'owner'` -> DENIED
8. Customer attempting to claim an unclaimed shop at `/shops/malgudi-angadi` -> DENIED
9. Customer attempting to decrement `stockQty` on `/shops/{shopId}/inventory/{id}` without an atomic `orders/{lastOrderId}` create -> DENIED
10. Customer attempting to read/write/delete another user's `/customers/{otherUid}/addresses/{addressId}` or inject out-of-range coordinates (`lat: 999`) -> DENIED
11. Shop Owner attempting to reopen a `'Completed'` or `'Cancelled'` order -> DENIED
12. Any user attempting to delete an order, user account, or shop document -> DENIED
