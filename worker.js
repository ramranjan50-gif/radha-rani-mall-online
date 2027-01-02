export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Cache-Control": "no-store, no-cache, must-revalidate",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders },
      });

    const isAuthorized = () => {
      const token = env.ADMIN_TOKEN;
      if (!token) return false;
      const auth = request.headers.get("Authorization") || "";
      return auth === `Bearer ${token}`;
    };

    const parseJsonArray = (val) => {
      if (Array.isArray(val)) return val.filter(Boolean);
      if (typeof val !== "string" || !val.trim()) return [];
      try {
        const parsed = JSON.parse(val);
        return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
      } catch {
        return val.split(",").map((s) => s.trim()).filter(Boolean);
      }
    };

    try {
      // GET /api/products — returns sizes, colors & multiple images (1-5)
      if (url.pathname === "/api/products" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT id, name, category, price, mrp, stock, sizes, colors, image_url, images, isNew, hidden, description FROM products ORDER BY rowid DESC"
        ).all();

        const products = (results || []).map((row) => {
          const imgs = parseJsonArray(row.images);
          if (!imgs.length && row.image_url) imgs.push(row.image_url);
          return {
            ...row,
            sizes: parseJsonArray(row.sizes),
            colors: parseJsonArray(row.colors),
            images: imgs,
            image_url: row.image_url || imgs[0] || "",
            isNew: Boolean(row.isNew),
            hidden: Boolean(row.hidden),
          };
        });
        return json(products);
      }

      // POST /api/products — upsert product with multiple images array (Admin)
      if (url.pathname === "/api/products" && request.method === "POST") {
        if (!isAuthorized()) return json({ error: "Unauthorized" }, 401);
        const body = await request.json();
        const id = String(body.id || "").trim().toUpperCase();
        if (!id) return json({ error: "Product id is required" }, 400);

        const sizesJson = JSON.stringify(parseJsonArray(body.sizes));
        const colorsJson = JSON.stringify(parseJsonArray(body.colors));
        const imagesArr = parseJsonArray(body.images).slice(0, 5);
        const coverImg = String(body.image_url || imagesArr[0] || "");
        if (coverImg && !imagesArr.length) imagesArr.push(coverImg);
        const imagesJson = JSON.stringify(imagesArr);

        await env.DB.prepare(
          `INSERT INTO products (id, name, category, price, mrp, stock, sizes, colors, image_url, images, isNew, hidden, description)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             category = excluded.category,
             price = excluded.price,
             mrp = excluded.mrp,
             stock = excluded.stock,
             sizes = excluded.sizes,
             colors = excluded.colors,
             image_url = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE products.image_url END,
             images = CASE WHEN excluded.images != '[]' THEN excluded.images ELSE products.images END,
             isNew = excluded.isNew,
             hidden = excluded.hidden,
             description = excluded.description`
        )
          .bind(
            id,
            String(body.name || ""),
            String(body.category || "Men's"),
            Number(body.price || 0),
            Number(body.mrp ?? body.price ?? 0),
            Number(body.stock ?? 0),
            sizesJson,
            colorsJson,
            coverImg,
            imagesJson,
            body.isNew ? 1 : 0,
            body.hidden ? 1 : 0,
            String(body.description || "")
          )
          .run();

        return json({ ok: true, id, images: imagesArr });
      }

      // DELETE /api/products/:id (Admin)
      if (url.pathname.startsWith("/api/products/") && request.method === "DELETE") {
        if (!isAuthorized()) return json({ error: "Unauthorized" }, 401);
        const id = decodeURIComponent(url.pathname.split("/").pop()).toUpperCase();
        await env.DB.prepare("DELETE FROM products WHERE id = ?1").bind(id).run();
        return json({ ok: true, id });
      }

      // GET /api/orders/track?phone=9876543210 (Public Customer Tracking)
      if (url.pathname === "/api/orders/track" && request.method === "GET") {
        const phone = String(url.searchParams.get("phone") || "").replace(/\D/g, "");
        if (phone.length < 10) return json({ error: "Valid 10-digit phone required" }, 400);
        const { results } = await env.DB.prepare(
          "SELECT id, status, subtotal, delivery_address, pincode, items_json, created_at FROM orders WHERE customer_phone = ?1 ORDER BY created_at DESC LIMIT 20"
        )
          .bind(phone.slice(-10))
          .all();
        return json(results || []);
      }

      // GET /api/orders (Admin)
      if (url.pathname === "/api/orders" && request.method === "GET") {
        if (!isAuthorized()) return json({ error: "Unauthorized" }, 401);
        const { results } = await env.DB.prepare(
          "SELECT * FROM orders ORDER BY created_at DESC"
        ).all();
        return json(results || []);
      }

      // POST /api/orders (Storefront & Admin)
      if (url.pathname === "/api/orders" && request.method === "POST") {
        const body = await request.json();
        const orderId = String(body.id || "ORD-" + Date.now().toString().slice(-6));
        const itemsJson =
          typeof body.items === "string"
            ? body.items
            : JSON.stringify(body.items || body.items_json || []);
        const pin = String(body.pincode || "").trim();
        const addr = String(body.delivery_address || body.address || "").trim();
        const phone = String(body.customer_phone || body.phone || "")
          .replace(/\D/g, "")
          .slice(-10);

        await env.DB.prepare(
          `INSERT INTO orders (id, customer_id, customer_name, customer_phone, delivery_address, pincode, items_json, subtotal, status, payment_method, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, datetime('now'))`
        )
          .bind(
            orderId,
            body.customer_id || null,
            String(body.customer_name || body.name || ""),
            phone,
            addr,
            pin,
            itemsJson,
            Number(body.subtotal || body.total || 0),
            String(body.status || "Pending"),
            String(body.payment_method || "COD / Pay at Store")
          )
          .run();

        // Auto-save/update customer in customers table
        if (phone.length === 10) {
          await env.DB.prepare(
            `INSERT INTO customers (name, phone, address, pincode, created_at)
             VALUES (?1, ?2, ?3, ?4, datetime('now'))
             ON CONFLICT(phone) DO UPDATE SET
               name = excluded.name,
               address = excluded.address,
               pincode = excluded.pincode`
          )
            .bind(String(body.customer_name || body.name || ""), phone, addr, pin)
            .run()
            .catch(() => {});
        }

        return json({ ok: true, id: orderId });
      }

      // PATCH /api/orders/:id (Admin Status Update)
      if (url.pathname.startsWith("/api/orders/") && request.method === "PATCH") {
        if (!isAuthorized()) return json({ error: "Unauthorized" }, 401);
        const id = decodeURIComponent(url.pathname.split("/").pop());
        const body = await request.json();
        await env.DB.prepare("UPDATE orders SET status = ?1 WHERE id = ?2")
          .bind(String(body.status || "Pending"), id)
          .run();
        return json({ ok: true, id, status: body.status });
      }

      // DELETE /api/orders/:id (Admin)
      if (url.pathname.startsWith("/api/orders/") && request.method === "DELETE") {
        if (!isAuthorized()) return json({ error: "Unauthorized" }, 401);
        const id = decodeURIComponent(url.pathname.split("/").pop());
        await env.DB.prepare("DELETE FROM orders WHERE id = ?1").bind(id).run();
        return json({ ok: true, id });
      }

      // GET /api/customers (Admin)
      if (url.pathname === "/api/customers" && request.method === "GET") {
        if (!isAuthorized()) return json({ error: "Unauthorized" }, 401);
        const { results } = await env.DB.prepare(
          "SELECT * FROM customers ORDER BY created_at DESC"
        ).all();
        return json(results || []);
      }

      // DELETE /api/customers/:phone (Admin)
      if (url.pathname.startsWith("/api/customers/") && request.method === "DELETE") {
        if (!isAuthorized()) return json({ error: "Unauthorized" }, 401);
        const phone = decodeURIComponent(url.pathname.split("/").pop());
        await env.DB.prepare("DELETE FROM customers WHERE phone = ?1").bind(phone).run();
        return json({ ok: true, phone });
      }

      // Static assets fallback with no-cache headers for APK/browser freshness
      if (env.ASSETS) {
        const assetRes = await env.ASSETS.fetch(request);
        const newHeaders = new Headers(assetRes.headers);
        newHeaders.set("Cache-Control", "no-store, no-cache, must-revalidate");
        return new Response(assetRes.body, {
          status: assetRes.status,
          statusText: assetRes.statusText,
          headers: newHeaders,
        });
      }

      return json({ error: "Not found" }, 404);
    } catch (err) {
      return json({ error: err.message || "Internal Server Error" }, 500);
    }
  },
};
