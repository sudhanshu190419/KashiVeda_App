// Step 2: database-level verification (expiry guard, checkout lease, overpayment trigger).
// Synthetic payment_orders/transactions here are DB fixtures, NOT Razorpay payments.
const lib = require("./lib");
const { rest, rpc, loadState, saveState } = lib;

const PANDIT = "b220de15-7234-4df6-b6a9-8506b6f37962";
const PUJA = "bdeff863-337e-418d-be1f-0cb71d0434e1";

async function insertOrder(row) {
  const r = await rest("payment_orders", { method: "POST", body: row, prefer: "return=representation" });
  return r[0];
}

async function main() {
  const st = loadState();
  const token = st.customerToken;

  // Disposable booking D for database fixture tests.
  await rest(`pandit_puja_services?pandit_id=eq.${PANDIT}&puja_service_id=eq.${PUJA}`, {
    method: "PATCH",
    body: { remote_price: 1000 },
  });
  const created = await rpc(
    "create_or_validate_booking",
    {
      p_pandit_id: PANDIT,
      p_puja_service_id: PUJA,
      p_service_mode: "remote",
      p_scheduled_start_at: "2026-11-17T10:00:00+05:30",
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
  const bookingD = created.booking_id;
  console.log("booking D:", bookingD, "total", created.total_amount, "advance", created.advance_amount);

  const past = new Date(Date.now() - 3600 * 1000).toISOString();
  const base = {
    booking_id: bookingD,
    purpose: "booking_balance",
    amount: 500,
    currency: "INR",
    provider: "razorpay",
    due_at: past,
  };

  const orderX = await insertOrder({ ...base, status: "created", provider_order_id: "order_KVTESTEXPIRYNOEXPIRE" });
  const orderY = await insertOrder({ ...base, status: "created", provider_order_id: null });
  const orderZ = await insertOrder({ ...base, status: "created", provider_order_id: null, due_at: null });
  console.log("fixture orders:", { orderX: orderX.id, orderY: orderY.id, orderZ: orderZ.id });

  // --- Expiry guard -------------------------------------------------------
  const sweep = await rpc("expire_stale_payment_orders", { p_batch_limit: 100 });
  console.log("sweeper result:", JSON.stringify(sweep));
  const afterSweep = await rest(
    `payment_orders?select=id,status,provider_order_id&id=in.(${[orderX.id, orderY.id, orderZ.id].join(",")})`
  );
  console.log("after sweep:", JSON.stringify(afterSweep));

  // --- Checkout lease -----------------------------------------------------
  const tA = "11111111-1111-4111-8111-111111111111";
  const tB = "22222222-2222-4222-8222-222222222222";
  const claim1 = await rpc("claim_balance_checkout_lease", {
    p_payment_order_id: orderZ.id,
    p_lease_seconds: 180,
    p_lease_token: tA,
  });
  console.log("claim A:", JSON.stringify(claim1));
  const claim2 = await rpc("claim_balance_checkout_lease", {
    p_payment_order_id: orderZ.id,
    p_lease_seconds: 180,
    p_lease_token: tB,
  });
  console.log("claim B (concurrent):", JSON.stringify(claim2));
  const renew = await rpc("claim_balance_checkout_lease", {
    p_payment_order_id: orderZ.id,
    p_lease_seconds: 180,
    p_lease_token: tA,
  });
  console.log("renew A:", JSON.stringify(renew));
  await rest(`payment_orders?id=eq.${orderZ.id}`, {
    method: "PATCH",
    body: { checkout_lease_expires_at: new Date(Date.now() - 60000).toISOString() },
  });
  const claimAfterExpiry = await rpc("claim_balance_checkout_lease", {
    p_payment_order_id: orderZ.id,
    p_lease_seconds: 180,
    p_lease_token: tB,
  });
  console.log("claim B after lease expiry:", JSON.stringify(claimAfterExpiry));

  // --- Overpayment trigger ------------------------------------------------
  const tx1 = await rest("payment_transactions", {
    method: "POST",
    prefer: "return=representation",
    body: {
      payment_order_id: orderZ.id,
      provider_payment_id: "pay_KVFIXTURE500",
      amount: 500,
      status: "captured",
      paid_at: new Date().toISOString(),
      raw_response: { source: "dbfixture" },
    },
  });
  console.log("tx1 (500 of 1000 due):", tx1[0].id);
  const refundsAfterTx1 = await rest(`refunds?select=id,amount,status&payment_transaction_id=eq.${tx1[0].id}`);
  console.log("refunds after tx1:", JSON.stringify(refundsAfterTx1));

  const orderW = await insertOrder({ ...base, status: "created", provider_order_id: null, due_at: null });
  const tx2 = await rest("payment_transactions", {
    method: "POST",
    prefer: "return=representation",
    body: {
      payment_order_id: orderW.id,
      provider_payment_id: "pay_KVFIXTURE700",
      amount: 700,
      status: "captured",
      paid_at: new Date().toISOString(),
      raw_response: { source: "dbfixture" },
    },
  });
  console.log("tx2 (700 with 500 already captured):", tx2[0].id);
  const refundsAfterTx2 = await rest(`refunds?select=id,amount,status,reason&payment_transaction_id=eq.${tx2[0].id}`);
  console.log("refunds after tx2:", JSON.stringify(refundsAfterTx2));

  // Re-touching the same capture must not stack a second refund.
  await rest(`payment_transactions?id=eq.${tx2[0].id}`, { method: "PATCH", body: { amount: 700 } });
  const refundsAfterRepeat = await rest(`refunds?select=id,amount,status&payment_transaction_id=eq.${tx2[0].id}`);
  console.log("refunds after repeated update:", JSON.stringify(refundsAfterRepeat));

  saveState({
    dbTests: {
      bookingD,
      orderX: orderX.id,
      orderY: orderY.id,
      orderZ: orderZ.id,
      orderW: orderW.id,
      tx1: tx1[0].id,
      tx2: tx2[0].id,
      refundIds: (refundsAfterTx2 || []).map((r) => r.id),
    },
  });
  console.log("saved");
}

main().catch((e) => {
  console.error("FATAL", e.message);
  process.exit(1);
});
