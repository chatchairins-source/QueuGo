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
    private fun body(note: String?, expectedFee: Double? = null) = api.checkoutBody(
        auth, "request", shop, listOf(CartLine(product, 2)), CustomerLocation(15.0, 103.0, "address"), note, expectedFee
    )

    private fun eligibleQuote() = JSONObject()
        .put("quote_kind", "queuego_delivery_checkout_preview_v1")
        .put("quote_mode", "authoritative_preflight")
        .put("checkout_integrated", true)
        .put("client_checkout_wired", false)
        .put("free_delivery_applied", false)
        .put("free_delivery_enabled", true)
        .put("free_delivery_eligible", true)
        .put("free_delivery_will_apply", true)
        .put("subtotal", 100.0)
        .put("base_delivery_fee", 30.0)
        .put("customer_delivery_fee", 0.0)
        .put("store_subsidy_amount", 30.0)
        .put("rider_delivery_payout", 30.0)
        .put("total_amount", 100.0)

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

    @Test fun checkoutBodyUsesTheServerQuotedCustomerFeeInsteadOfLocalDistanceEstimate() {
        val payload = JSONObject(body(null, 0.0).toString())
        assertEquals(0.0, payload.getDouble("p_expected_delivery_fee"), 0.0)
        assertEquals(100.0, payload.getDouble("p_expected_subtotal"), 0.0)
    }

    @Test fun authoritativeQuoteParsesFullStoreSubsidyAndPreservesRiderPayout() {
        val quote = parseCustomerDeliveryQuote(eligibleQuote())
        assertEquals(100.0, quote.subtotal, 0.0)
        assertEquals(30.0, quote.baseDeliveryFee, 0.0)
        assertEquals(0.0, quote.customerDeliveryFee, 0.0)
        assertEquals(30.0, quote.storeSubsidyAmount, 0.0)
        assertEquals(30.0, quote.riderDeliveryPayout, 0.0)
        assertEquals(100.0, quote.totalAmount, 0.0)
        assertTrue(quote.freeDeliveryWillApply)
        assertTrue(quote.checkoutIntegrated)
    }

    @Test fun previewOnlyOrUnintegratedQuoteFailsClosed() {
        val preview = eligibleQuote().put("quote_mode", "preview_only").put("checkout_integrated", false)
        assertThrows(IllegalArgumentException::class.java) {
            parseCustomerDeliveryQuote(preview)
        }
    }

    @Test fun ineligibleQuoteMustKeepTheFullCustomerFeeAndNoStoreSubsidy() {
        val ineligible = eligibleQuote()
            .put("free_delivery_eligible", false)
            .put("free_delivery_will_apply", false)
            .put("customer_delivery_fee", 30.0)
            .put("store_subsidy_amount", 0.0)
            .put("total_amount", 130.0)
        val quote = parseCustomerDeliveryQuote(ineligible)
        assertEquals(30.0, quote.customerDeliveryFee, 0.0)
        assertEquals(0.0, quote.storeSubsidyAmount, 0.0)
        assertFalse(quote.freeDeliveryWillApply)
    }
}
