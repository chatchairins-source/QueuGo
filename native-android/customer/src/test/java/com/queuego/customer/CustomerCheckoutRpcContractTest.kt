package com.queuego.customer

import com.queuego.shared.NativeAuth
import com.queuego.shared.NativeSession
import com.queuego.shared.NativeUser
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Serialize the actual client body without calling Auth, checkout, or Production. */
class CustomerCheckoutRpcContractTest {
    private val api = CustomerApi()
    private val auth = NativeAuth(
        NativeSession("unit-test-user", "unused", null, 0L, "unit-test-session"),
        NativeUser("unit-test-user", "unit-test-user", "", "customer", "active")
    )
    private val shop = CustomerShop("shop", "", "food", null, null, null, 15.0, 103.0, true)
    private val product = CustomerProduct("product", "shop", "", null, 50.0, 50.0, null, true)
    private fun body(note: String?, expectedDeliveryFee: Double = 30.0) = api.checkoutBody(
        auth, "request", shop, listOf(CartLine(product, 2)), CustomerLocation(15.0, 103.0, "address"),
        note, expectedDeliveryFee
    )

    private fun quoteJson(
        quoteMode: String = "checkout_authoritative",
        checkoutIntegrated: Boolean = true,
        subtotal: Double = 100.0,
        baseFee: Double = 30.0,
        customerFee: Double = 0.0,
        subsidy: Double = 30.0,
        riderPayout: Double = 30.0,
        total: Double = 100.0,
        enabled: Boolean = true,
        eligible: Boolean = true,
        applied: Boolean = true
    ) = JSONObject()
        .put("quote_kind", "queuego_delivery_checkout_quote_v1")
        .put("quote_mode", quoteMode)
        .put("checkout_integrated", checkoutIntegrated)
        .put("shop_id", "shop")
        .put("subtotal", subtotal)
        .put("base_delivery_fee", baseFee)
        .put("customer_delivery_fee", customerFee)
        .put("delivery_fee", customerFee)
        .put("store_subsidy_amount", subsidy)
        .put("rider_delivery_payout", riderPayout)
        .put("total_amount", total)
        .put("free_delivery_enabled", enabled)
        .put("free_delivery_eligible", eligible)
        .put("free_delivery_applied", applied)
        .put("free_delivery_reason", JSONObject.NULL)
        .put("minimum_order_amount", 100.0)
        .put("max_subsidy_amount", 30.0)

    @Test fun absentAndBlankNotesKeepRequiredNamedArgumentAfterWireSerialization() {
        for (note in listOf(null, "", "   ")) {
            val payload = JSONObject(body(note).toString())
            assertEquals(setOf("p_order_id", "p_shop_id", "p_items", "p_delivery_lat", "p_delivery_lng",
                "p_delivery_address", "p_expected_subtotal", "p_expected_delivery_fee", "p_note"), payload.keys().asSequence().toSet())
            assertTrue(payload.has("p_note"))
            assertTrue(payload.isNull("p_note"))
            assertEquals("request", payload.getString("p_order_id"))
            assertEquals(2, payload.getJSONArray("p_items").getJSONObject(0).getInt("qty"))
            assertEquals(100.0, payload.getDouble("p_expected_subtotal"), 0.0)
        }
    }

    @Test fun enteredNoteSurvivesSerializationAndTrimming() {
        assertEquals("ไม่เผ็ด", JSONObject(body("  ไม่เผ็ด  ").toString()).getString("p_note"))
    }

    @Test fun checkoutUsesTheServerQuotedCustomerFee() {
        assertEquals(0.0, JSONObject(body(null, 0.0).toString()).getDouble("p_expected_delivery_fee"), 0.0)
        assertEquals(30.0, JSONObject(body(null, 30.0).toString()).getDouble("p_expected_delivery_fee"), 0.0)
    }

    @Test fun authoritativeFreeDeliveryQuotePreservesStoreSubsidyAndRiderPayout() {
        val quote = customerDeliveryQuoteFromJson(quoteJson())
        assertEquals("shop", quote.shopId)
        assertEquals(100.0, quote.subtotal, 0.0)
        assertEquals(0.0, quote.customerDeliveryFee, 0.0)
        assertEquals(30.0, quote.storeSubsidyAmount, 0.0)
        assertEquals(30.0, quote.riderDeliveryPayout, 0.0)
        assertTrue(quote.freeDeliveryApplied)
    }

    @Test fun ordinaryQuoteKeepsCustomerFeeAndNoStoreSubsidy() {
        val quote = customerDeliveryQuoteFromJson(
            quoteJson(
                customerFee = 30.0,
                subsidy = 0.0,
                total = 130.0,
                enabled = false,
                eligible = false,
                applied = false
            )
        )
        assertEquals(30.0, quote.customerDeliveryFee, 0.0)
        assertEquals(0.0, quote.storeSubsidyAmount, 0.0)
        assertFalse(quote.freeDeliveryApplied)
    }

    @Test fun previewOnlyQuoteIsRejected() {
        val accepted = runCatching {
            customerDeliveryQuoteFromJson(quoteJson(quoteMode = "preview_only", checkoutIntegrated = false))
        }.isSuccess
        assertFalse(accepted)
    }

    @Test fun mismatchedStoreSubsidyAndRiderPayoutAreRejected() {
        val accepted = runCatching {
            customerDeliveryQuoteFromJson(quoteJson(subsidy = 20.0))
        }.isSuccess
        assertFalse(accepted)
    }

    @Test fun mismatchedCheckoutTotalIsRejected() {
        val accepted = runCatching {
            customerDeliveryQuoteFromJson(quoteJson(total = 99.0))
        }.isSuccess
        assertFalse(accepted)
    }

    @Test fun checkoutRejectsFreshQuoteWhenStoreFundingPolicyChanges() {
        val displayed = customerDeliveryQuoteFromJson(quoteJson())
        val fresh = customerDeliveryQuoteFromJson(
            quoteJson(
                customerFee = 30.0,
                subsidy = 0.0,
                total = 130.0,
                enabled = false,
                eligible = false,
                applied = false
            )
        )

        assertFalse(customerDeliveryQuoteMatches(displayed, fresh))
    }

    @Test fun checkoutAcceptsFreshQuoteWhenDisplayedAmountsAndPolicyMatch() {
        val displayed = customerDeliveryQuoteFromJson(quoteJson())
        val fresh = customerDeliveryQuoteFromJson(quoteJson())

        assertTrue(customerDeliveryQuoteMatches(displayed, fresh))
    }

    @Test fun authoritativeQuoteRequestContainsOnlyServerQuoteInputs() {
        val payload = api.quoteRequestBody(
            "shop",
            listOf(CartLine(product, 2)),
            CustomerLocation(15.0, 103.0, "address")
        )
        assertEquals(setOf("p_shop_id", "p_items", "p_delivery_lat", "p_delivery_lng"),
            payload.keys().asSequence().toSet())
        assertEquals("shop", payload.getString("p_shop_id"))
        assertEquals("product", payload.getJSONArray("p_items").getJSONObject(0).getString("product_id"))
        assertEquals(2, payload.getJSONArray("p_items").getJSONObject(0).getInt("qty"))
        assertFalse(payload.has("p_expected_delivery_fee"))
        assertFalse(payload.has("p_expected_subtotal"))
    }

    @Test fun authoritativeQuoteRejectsCrossShopCartLines() {
        val otherShopProduct = product.copy(shopId = "another-shop")
        try {
            api.quoteRequestBody("shop", listOf(CartLine(otherShopProduct, 1)),
                CustomerLocation(15.0, 103.0, "address"))
            fail("cross-shop product must be rejected before quote RPC")
        } catch (_: IllegalArgumentException) {
            // Expected: the quote request must never mix shops.
        }
    }

    @Test fun authoritativeQuoteRejectsInvalidCoordinatesAndEmptyCart() {
        try {
            api.quoteRequestBody("shop", emptyList(), CustomerLocation(15.0, 103.0, "address"))
            fail("empty cart must be rejected")
        } catch (_: IllegalArgumentException) { }
        try {
            api.quoteRequestBody("shop", listOf(CartLine(product, 1)),
                CustomerLocation(0.0, 0.0, "address"))
            fail("zero coordinates must be rejected")
        } catch (_: IllegalArgumentException) { }
    }
}
