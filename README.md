# FreshBasket Grocery ERP & POS

A standalone **Grocery & Supermarket ERP + POS** system separated cleanly from `pharma-erp`:
- **Backend Port:** `3001`
- **Frontend UI Port:** `5174`
- **Database:** plain table names in the database's default schema (`dbo` on SQL Server, `public` on PostgreSQL), switchable between MS SQL Server and PostgreSQL via `DB_CLIENT`.

## Key Grocery Capabilities
- **Weight & Loose-Item POS Billing:** Supports fractional `KG`/`LITER` items alongside whole-unit `PACK`/`PCS` validation (`allow_decimal_qty`).
- **Barcode Lookup & MRP Savings:** Instant barcode search (`GET /api/v1/products/barcode/:barcode`), MRP vs. Selling Price savings, and loyalty points.
- **Perishable Lot Tracking & Wastage Write-Offs:** Tracks perishable expiry lots and logs spoilage (`POST /api/v1/wastage`) with balanced accounting.
- **Double-Entry Accounting:** Auto-posts Sales, COGS, Purchases, and Wastage journals to `grocery.journal_lines`.

## Run Commands
```powershell
npm run migrate
npm run seed
npm run dev      # Backend on http://localhost:3001
npm run ui:dev   # React POS UI on http://localhost:5174
npm test
```
