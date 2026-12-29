package com.queuego.merchant

import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MerchantDashboardSummaryTest {
    private val today = LocalDate.parse("2026-10-26")
    private val zone = ZoneId.of("Asia/Bangkok")

    @Test fun matchesWebLocalDayAndOrderStatusGroups() {
        val orders = listOf(
            order("shop_accepted", "2026-10-25T17:30:00Z"),
            order("preparing", "2026-10-26T12:00:00+07:00"),
            order("completed", "2026-10-26T14:00:00+07:00"),
            order("delivered", "2026-10-26T15:00:00+07:00"),
            order("cancelled", "2026-10-26T16:00:00+07:00"),
            order("pending_shop", "2026-10-25T16:59:00Z")
        )

        assertEquals(MerchantDashboardSummary(5, 2, 2, 1), merchantDashboardSummary(orders, today, zone))
    }

    @Test fun summaryAndTimeRemainBangkokWhenDeviceUsesAnotherTimezone() {
        val original = java.util.TimeZone.getDefault()
        try {
            java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("America/Los_Angeles"))
            val rows = listOf(order("completed", "2026-10-25T17:00:00Z"),
                order("no_rider_available", "2026-10-26T16:59:59Z"),
                order("completed", "2026-10-26T17:00:00Z"))
            assertEquals(MerchantDashboardSummary(2, 1, 0, 1), merchantDashboardSummary(rows, today))
            assertEquals("00:00 น.", merchantOrderTimeLabel("2026-10-25T17:00:00Z"))
            assertEquals("26 ต.ค. 2569", merchantOrderDateLabel("2026-10-25T17:00:00Z"))
        } finally {
            java.util.TimeZone.setDefault(original)
        }
    }

    @Test fun financialDetailsUseSavedFeeAndDiscountedTotal() {
        val saved = order("completed", "2026-10-26T10:00:00Z").copy(total = 120.0, deliveryFee = 30.0,
            savedGpAmount = 10.0, savedDiscountAmount = 10.0)
        assertEquals(80.0, merchantOrderSavedNet(saved)!!, 0.001)
        assertEquals(null, merchantOrderSavedNet(saved.copy(savedGpAmount = null)))
        assertEquals(null, merchantOrderSavedNet(saved.copy(total = Double.NaN)))
    }

    @Test fun productToggleRequiresExactBackendAcknowledgement() {
        val row = org.json.JSONObject().put("id", "product-1").put("available", false)
        assertTrue(merchantProductAvailabilityAcknowledged(org.json.JSONArray().put(row), "product-1", false))
        assertFalse(merchantProductAvailabilityAcknowledged(org.json.JSONArray(), "product-1", false))
        assertFalse(merchantProductAvailabilityAcknowledged(org.json.JSONArray().put(row), "product-1", true))
        assertFalse(merchantProductAvailabilityAcknowledged(org.json.JSONArray().put(row), "other-product", false))
        assertFalse(merchantProductAvailabilityAcknowledged(org.json.JSONObject(), "product-1", false))
    }

    @Test fun ordersWithoutUsableTimestampAreNotCountedAsToday() {
        assertEquals(
            MerchantDashboardSummary(0, 0, 0, 0),
            merchantDashboardSummary(listOf(order("completed", null)), today, zone)
        )
    }

    @Test fun dateLabelUsesWebThaiCalendarYear() {
        assertEquals("26 ต.ค. 2569", merchantDashboardDateLabel(today))
    }

    @Test fun orderStatusFiltersMatchWebBuckets() {
        assertEquals("pending", merchantOrderFilterBucket("pending_shop"))
        assertEquals("preparing", merchantOrderFilterBucket("shop_accepted"))
        assertEquals("preparing", merchantOrderFilterBucket("rider_to_shop"))
        assertEquals("searching", merchantOrderFilterBucket("searching_rider"))
        assertEquals("ready", merchantOrderFilterBucket("waiting_rider"))
        assertEquals("delivering", merchantOrderFilterBucket("delivering"))
        assertEquals("delivering", merchantOrderFilterBucket("rider_to_customer", "2026-10-26T10:00:00Z"))
        assertEquals("done", merchantOrderFilterBucket("delivered"))
        assertEquals("cancel", merchantOrderFilterBucket("no_rider_available"))
    }

    private fun order(status: String, createdAt: String?) = MerchantOrder(
        id = status + (createdAt ?: "unknown"),
        number = "QG-1",
        status = status,
        subtotal = 0.0,
        deliveryFee = 0.0,
        total = 0.0,
        note = null,
        createdAt = createdAt,
        preparingAt = null,
        readyAt = null,
        customerName = "สมชาย"
    )

    @Test fun orderProgressMatchesWebStagesAndHidesTerminalFailures() {
        assertEquals(0, merchantOrderProgressStage("pending"))
        assertEquals(1, merchantOrderProgressStage("searching_rider"))
        assertEquals(2, merchantOrderProgressStage("preparing"))
        assertEquals(3, merchantOrderProgressStage("picked_up"))
        assertEquals(4, merchantOrderProgressStage("completed"))
        assertTrue(merchantOrderShowsProgress("completed"))
        assertFalse(merchantOrderShowsProgress("cancelled"))
        assertFalse(merchantOrderShowsProgress("no_rider_available"))
    }

    @Test fun completedOrderIssueReportMatchesWebEligibility() {
        assertTrue(merchantOrderCanReportIssue("completed"))
        assertFalse(merchantOrderCanReportIssue("delivered"))
        assertFalse(merchantOrderCanReportIssue("cancelled"))
        assertFalse(merchantOrderCanReportIssue("no_rider_available"))
    }

    @Test fun orderSearchMatchesWebOrderNumberAndCustomerName() {
        val sample = order("preparing", "2026-10-26T10:00:00+07:00").copy(number = "QT-1234")
        assertEquals(true, merchantOrderSearchMatches(sample, "qt-12"))
        assertEquals(true, merchantOrderSearchMatches(sample, "สมชาย"))
        assertEquals(false, merchantOrderSearchMatches(sample, "unmatched"))
    }
}
