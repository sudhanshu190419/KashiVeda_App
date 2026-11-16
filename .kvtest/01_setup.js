// Step 1: create a demo customer and three demo bookings through the real RPC workflows.
const fs = require("fs");
const path = require("path");
const lib = require("./lib");
const { URL, ANON, SERVICE, rest, rpc, signIn, saveState, loadState } = lib;

const PANDIT = "b220de15-7234-4df6-b6a9-8506b6f37962";
const PUJA = "bdeff863-337e-418d-be1f-0cb71d0434e1";
const PASSWORD = "KashiTest#2026";

async function main() {
  const email = `kashi.balance.qa.${Date.now()}@gmail.com`;
  const create = await fetch(URL + "/auth/v1/admin/users", {
    method: "POST",
    headers: { apikey: SERVICE, Authorization: "Bearer " + SERVICE, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD, email_confirm: true, user_metadata: { display_name: "Balance QA" } }),
  });
  const user = await create.json();
  if (!create.ok) throw new Error("create user failed: " + JSON.stringify(user).slice(0, 300));
  console.log("customer created:", user.id, email);

  const session = await signIn(email, PASSWORD);
  const token = session.access_token;
  saveState({ customer: { id: user.id, email, password: PASSWORD }, customerToken: token });

  const profile = await rest(`profiles?select=id,display_name,status,email&id=eq.${user.id}`);
  console.log("profile row:", JSON.stringify(profile));

  // The app's real booking workflow computes totals from pandit_puja_services pricing.
  const scenarios = [
    { key: "A", remote_price: 1000, slot: "2026-11-16T10:00:00+05:30" },
    { key: "B", remote_price: 1200, slot: "2026-11-16T12:00:00+05:30" },
    { key: "C", remote_price: 800, slot: "2026-11-16T14:00:00+05:30" },
  ];

  const out = loadState();
  out.bookings = out.bookings || {};
  out.priceBackup = out.priceBackup || null;

  const current = await rest(
    `pandit_puja_services?select=pandit_id,puja_service_id,remote_price,home_price&pandit_id=eq.${PANDIT}&puja_service_id=eq.${PUJA}`
  );
  out.priceBackup = current[0] ? { remote_price: current[0].remote_price, home_price: current[0].home_price } : null;
  console.log("price backup:", JSON.stringify(out.priceBackup));

  for (const s of scenarios) {
    await rest(`pandit_puja_services?pandit_id=eq.${PANDIT}&puja_service_id=eq.${PUJA}`, {
      method: "PATCH",
      body: { remote_price: s.remote_price },
    });

    const t0 = Date.now();
    let data;
    try {
      data = await rpc(
        "create_or_validate_booking",
        {
          p_pandit_id: PANDIT,
          p_puja_service_id: PUJA,
          p_service_mode: "remote",
          p_scheduled_start_at: s.slot,
          p_address_id: null,
          p_temple_id: null,
          p_samagri_package_id: null,
          p_custom_samagri_item_ids: null,
          p_custom_samagri_quantities: null,
          p_prasad_item_ids: null,
          p_prasad_quantities: null,
        },
        token
      );
    } catch (e) {
      console.log(`booking ${s.key} FAILED:`, e.message);
      continue;
    }
    console.log(`booking ${s.key} rpc (${Date.now() - t0}ms):`, JSON.stringify(data).slice(0, 500));

    const bookingId = data.booking_id || data.id;
    const booking = await rest(
      `bookings?select=id,booking_number,status,total_amount,advance_amount,balance_amount,advance_percent,service_mode,scheduled_start_at&id=eq.${bookingId}`
    );
    const orders = await rest(
      `payment_orders?select=id,purpose,amount,status,provider_order_id,due_at&booking_id=eq.${bookingId}&order=created_at.asc`
    );
    out.bookings[s.key] = { booking: booking[0], orders, plannedPrice: s.remote_price };
    console.log(`booking ${s.key}:`, JSON.stringify(booking[0]));
    console.log(`orders ${s.key}:`, JSON.stringify(orders));
  }

  saveState(out);
  console.log("state saved");
}

main().catch((e) => {
  console.error("FATAL", e.message);
  process.exit(1);
});
