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
    private val quote = CustomerDeliveryQuote(
        subtotal = 100.0, baseDeliveryFee = 30.0, customerDeliveryFee = 12.0,
        storeSubsidyAmount = 18.0, riderDeliveryPayout = 30.0, totalAmount = 112.0,
        freeDeliveryEligible = true, freeDeliveryApplied = false, minimumOrderAmount = 100.0,
        freeDeliveryReason = null
    )
    private fun body(note: String?) = api.checkoutBody(
        auth, "request", shop, listOf(CartLine(product, 2)),
        CustomerLocation(15.0, 103.0, "address"), quote, note
    )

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
            assertEquals(12.0, payload.getDouble("p_expected_delivery_fee"), 0.0)
        }
    }

    @Test fun enteredNoteSurvivesSerializationAndTrimming() {
        assertEquals("ไม่เผ็ด", JSONObject(body("  ไม่เผ็ด  ").toString()).getString("p_note"))
    }

    @Test fun checkoutBodyUsesServerQuoteWhenClientCatalogPriceIsStale() {
        val staleCatalogProduct = product.copy(deliveryPrice = 999.0)
        val payload = api.checkoutBody(
            auth, "request", shop, listOf(CartLine(staleCatalogProduct, 2)),
            CustomerLocation(15.0, 103.0, "address"), quote, null
        )
        assertEquals(100.0, payload.getDouble("p_expected_subtotal"), 0.0)
        assertEquals(12.0, payload.getDouble("p_expected_delivery_fee"), 0.0)
    }

    @Test fun checkoutBodyRejectsNegativeOrNonFiniteQuoteAmounts() {
        val invalidQuotes = listOf(
            quote.copy(baseDeliveryFee = Double.NaN),
            quote.copy(customerDeliveryFee = -1.0),
            quote.copy(riderDeliveryPayout = Double.POSITIVE_INFINITY)
        )
        invalidQuotes.forEach { invalid ->
            try {
                api.checkoutBody(auth, "request", shop, listOf(CartLine(product, 2)),
                    CustomerLocation(15.0, 103.0, "address"), invalid, null)
                fail("invalid server quote must not be journaled")
            } catch (_: IllegalArgumentException) { }
        }
    }

    @Test fun checkoutBodyRejectsInvalidQuoteBreakdown() {
        try {
            api.checkoutBody(auth, "request", shop, listOf(CartLine(product, 2)),
                CustomerLocation(15.0, 103.0, "address"), quote.copy(storeSubsidyAmount = 0.0), null)
            fail("inconsistent subsidy must not be journaled")
        } catch (_: IllegalArgumentException) { }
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
