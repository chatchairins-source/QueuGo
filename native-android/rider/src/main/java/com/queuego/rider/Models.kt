package com.queuego.rider

import com.queuego.shared.nativeOrderNumber

data class QueueGoUser(
    val id: String,
    val name: String,
    val role: String,
    val status: String,
    val phone: String? = null
)

data class QueueGoSession(
    val authUserId: String,
    val accessToken: String,
    val refreshToken: String?,
    val expiresAtMs: Long,
    val sessionId: String
)

data class QueueGoAuth(
    val session: QueueGoSession,
    val user: QueueGoUser
)

data class RiderItem(
    val name: String,
    val description: String?,
    val quantity: Int,
    val unitPrice: Double,
    val totalPrice: Double,
    val imageUrl: String?
)

data class RiderVerificationDetails(
    val shopName: String?,
    val shopLogo: String?,
    val customerName: String?,
    val customerPhone: String?,
    val note: String?,
    val pickupInstructions: String? = null,
    val parkingInstructions: String? = null,
    val marketZone: String? = null,
    val marketStallNo: String? = null
)

data class RiderPickupGuide(
    val pickupInstructions: String?,
    val parkingInstructions: String?,
    val marketZone: String?,
    val marketStallNo: String?
)

data class RiderLoadSummary(
    val weightKg: Double?,
    val vehicleCapacityKg: Double?,
    val utilizationRatio: Double?,
    val state: String
)

data class RiderShopDisplay(
    val shopName: String?,
    val shopLogo: String?
)

internal fun cleanRiderOrderNote(note: String?): String? = com.queuego.shared.cleanOrderDisplayNote(note)

data class MarketPickup(
    val pickupId: String,
    val status: String,
    val shopName: String,
    val shopAddress: String?,
    val shopAmount: Double,
    val latitude: Double?,
    val longitude: Double?,
    val pickupInstructions: String? = null,
    val parkingInstructions: String? = null,
    val marketZone: String? = null,
    val marketStallNo: String? = null
) {
    val done: Boolean
        get() = status.uppercase() == "PICKED_UP" || status.uppercase() == "CANCELLED"
}

data class RiderJob(
    val id: String,
    val orderNumber: String?,
    val status: String,
    val pickupAddress: String?,
    val pickupLat: Double?,
    val pickupLng: Double?,
    val deliveryAddress: String?,
    val deliveryLat: Double?,
    val deliveryLng: Double?,
    val deliveryFee: Double?,
    val marketOrderId: String?,
    val offerExpiresAt: String? = null,
    val arrivedShopAt: String?,
    val arrivedCustomerAt: String?,
    val shopCash: Double? = null,
    val customerCash: Double? = null,
    val customerSubtotal: Double? = null,
    val customerDeliveryFee: Double? = null,
    val customerServiceFee: Double? = null,
    val fulfillmentVertical: String = "food",
    val rideDurationMinutes: Double? = null,
    val rideDistanceKm: Double? = null,
    val expressDurationMinutes: Double? = null,
    val expressDistanceKm: Double? = null,
    val expressItemType: String? = null,
    val expressWeightKg: Double? = null,
    val expressSize: String? = null,
    val expressVehicleType: String? = null,
    val expressSenderName: String? = null,
    val expressSenderPhone: String? = null,
    val expressReceiverName: String? = null,
    val expressReceiverPhone: String? = null,
    val expressInstructions: String? = null,
    val note: String? = null
) {
    val isPassenger: Boolean get() = fulfillmentVertical == "ride"
    val isExpress: Boolean get() = fulfillmentVertical == "express"

    val numberLabel: String
        get() = nativeOrderNumber(orderNumber)

    val isDelivering: Boolean
        get() = status == "picked_up" || status == "in_progress"

    val navigationTarget: Pair<Double, Double>?
        get() {
            val lat = if (isDelivering) deliveryLat else pickupLat
            val lng = if (isDelivering) deliveryLng else pickupLng
            return if (lat != null && lng != null) lat to lng else null
        }

    val shopArrived: Boolean
        get() = !arrivedShopAt.isNullOrBlank()

    val customerArrived: Boolean
        get() = !arrivedCustomerAt.isNullOrBlank()
}

data class RiderLaundryInvite(
    val inviteId: String,
    val hubId: String,
    val hubName: String,
    val shopName: String,
    val status: String,
    val createdAt: String?
)

data class RiderShopInvitation(
    val membershipId: String,
    val shopId: String,
    val shopName: String,
    val shopPhone: String?,
    val status: String,
    val invitedAt: String?
)

data class RiderShopDeliveryQueueItem(
    val orderId: String,
    val orderNumber: String?,
    val status: String,
    val deliveryAddress: String?,
    val riderPayout: Double,
    val storeFundedFreeDelivery: Boolean,
    val subsidy: Double
) {
    val statusLabel: String
        get() = when (status) {
            "rider_assigned" -> "รอร้านเตรียมสินค้า"
            "preparing" -> "ร้านกำลังเตรียม"
            "ready" -> "พร้อมรับสินค้า"
            "assigned" -> "มอบหมายแล้ว"
            "picked_up" -> "รับสินค้าแล้ว"
            "in_progress" -> "กำลังจัดส่ง"
            else -> status
        }
}

data class RiderLaundryJob(
    val jobId: String,
    val laundryOrderId: String,
    val orderNumber: String?,
    val leg: String,
    val jobStatus: String,
    val orderStatus: String?,
    val hubId: String?,
    val hubName: String?,
    val shopName: String?,
    val serviceName: String?,
    val actualQuantity: Double?,
    val pricingType: String?,
    val jobFee: Double,
    val fromAddress: String?,
    val fromLatitude: Double?,
    val fromLongitude: Double?,
    val toAddress: String?,
    val toLatitude: Double?,
    val toLongitude: Double?,
    val customerAmount: Double?,
    val actualKg: Double? = null,
    val createdAt: String? = null
) {
    val numberLabel: String
        get() = nativeOrderNumber(orderNumber)

    val isCollected: Boolean
        get() = jobStatus == "collected"

    val navigationTarget: Pair<Double, Double>?
        get() {
            val lat = if (isCollected) toLatitude else fromLatitude
            val lng = if (isCollected) toLongitude else fromLongitude
            return if (lat != null && lng != null) lat to lng else null
        }

    val routeLabel: String
        get() = if (leg == "pickup") "รับผ้าไปส่งร้าน" else "รับผ้าจากร้านไปคืนลูกค้า"
}

data class RiderLaundryState(
    val featureEnabled: Boolean = false,
    val modeEnabled: Boolean = false,
    val invites: List<RiderLaundryInvite> = emptyList(),
    val activeJob: RiderLaundryJob? = null,
    val pool: List<RiderLaundryJob> = emptyList()
)

internal fun RiderLaundryJob.asMapJob(): RiderJob = RiderJob(
    id = "laundry:" + jobId,
    orderNumber = orderNumber,
    status = if (isCollected) "in_progress" else "rider_assigned",
    pickupAddress = fromAddress,
    pickupLat = fromLatitude,
    pickupLng = fromLongitude,
    deliveryAddress = toAddress,
    deliveryLat = toLatitude,
    deliveryLng = toLongitude,
    deliveryFee = jobFee,
    marketOrderId = null,
    arrivedShopAt = null,
    arrivedCustomerAt = null,
    shopCash = null,
    customerCash = customerAmount
)

data class RiderBundleOrder(
    val bundleId: String,
    val job: RiderJob,
    val bundleSequence: Int,
    val dropRank: Int,
    val shopId: String?,
    val shopName: String,
    val originalDeliveryFee: Double,
    val customerSavings: Double,
    val riderExtraFee: Double,
    val detourKm: Double,
    val addedMinutes: Int,
    val routeSequence: String?,
    val pickupStopRank: Int? = null,
    val dropoffStopRank: Int? = null,
    val customerName: String? = null,
    val readyEstimateAt: String? = null,
    val readyWaitMinutes: Int? = null
)

data class RiderBundleCandidate(
    val orderId: String,
    val orderNumber: String?,
    val shopId: String?,
    val shopName: String,
    val pickupAddress: String?,
    val deliveryAddress: String?,
    val pickupLat: Double?,
    val pickupLng: Double?,
    val deliveryLat: Double?,
    val deliveryLng: Double?,
    val detourKm: Double,
    val addedMinutes: Int,
    val standaloneDeliveryFee: Double,
    val bundledDeliveryFee: Double,
    val customerSavings: Double,
    val riderExtraFee: Double,
    val routeSequence: String?
) {
    val numberLabel: String
        get() = nativeOrderNumber(orderNumber)
}

data class RiderBundleStop(val order: RiderBundleOrder, val pickup: Boolean, val rank: Int)

data class RiderRouteBundleState(
    val activeOrders: List<RiderBundleOrder> = emptyList(),
    val candidates: List<RiderBundleCandidate> = emptyList()
) {
    fun routeStops(): List<RiderBundleStop> {
        val live = activeOrders.filter { it.job.status !in setOf("cancelled", "completed") }
        val dynamic = live.any { it.pickupStopRank != null || it.dropoffStopRank != null }
        if (dynamic && live.any { it.pickupStopRank == null || it.dropoffStopRank == null }) return emptyList()
        val count = activeOrders.size
        return live.flatMap { order ->
            buildList {
                if (!order.job.isDelivering) add(RiderBundleStop(order, true, order.pickupStopRank ?: order.bundleSequence))
                add(RiderBundleStop(order, false, order.dropoffStopRank ?: (count + order.dropRank)))
            }
        }.sortedBy { it.rank }
    }

    fun currentOrder(): RiderBundleOrder? {
        if (activeOrders.any { it.pickupStopRank != null || it.dropoffStopRank != null }) {
            return routeStops().firstOrNull()?.order
        }
        val live = activeOrders.filter { it.job.status !in setOf("cancelled", "completed") }
        if (live.isEmpty()) return null

        // A picked-up order can already be in_progress while another bundled shop is
        // still waiting for pickup. Finish every authoritative pickup stop first.
        live.filter { it.job.status in setOf("rider_assigned", "preparing", "ready", "assigned") }
            .minByOrNull { it.bundleSequence }
            ?.let { return it }

        // After pickups are exhausted, follow the Production drop rank rather than
        // arbitrary bundle/list order. This also covers legacy picked_up reads.
        return live.filter { it.job.status in setOf("picked_up", "in_progress") }
            .minByOrNull { it.dropRank }
            ?: live.minByOrNull { it.bundleSequence }
    }
}

data class RiderProfileInfo(
    val profileId: String,
    val riderName: String?,
    val phone: String?,
    val vehicleType: String?,
    val vehiclePlate: String?,
    val vehicleStatus: String?,
    val vehicleVerifiedAt: String?,
    val profilePhoto: String? = null
)

data class RiderCashLedgerEntry(
    val orderId: String,
    val orderNumber: String?,
    val status: String,
    val deliveryFee: Double,
    val cashPaidMerchant: Double,
    val cashCollectedCustomer: Double,
    val createdAt: String?,
    val cashRefundedMerchant: Double = 0.0,
    val platformCancellationFunding: Double = 0.0,
    val platformCancellationFundingCash: Double = 0.0,
    val platformCancellationFundingStatus: String? = null,
    val platformCancellationFundingSettledAt: String? = null,
    val platformCancellationFundingReference: String? = null,
    val platformReplacementTarget: Double = 0.0,
    val platformReplacementOrderId: String? = null
) {
    val numberLabel: String
        get() = nativeOrderNumber(orderNumber)
}

data class RiderDeliveryReturn(
    val caseId: String,
    val orderId: String,
    val orderNumber: String?,
    val marketOrderId: String?,
    val status: String,
    val reason: String,
    val adminNote: String?,
    val expectedRefundAmount: Double,
    val returnStopCount: Int,
    val returnedStopCount: Int,
    val remainingStopCount: Int,
    val stopId: String?,
    val stopOrderId: String?,
    val stopSequence: Int?,
    val stopRefundAmount: Double,
    val shopId: String?,
    val shopName: String?,
    val shopAddress: String?,
    val shopLatitude: Double?,
    val shopLongitude: Double?,
    val ticketId: String?,
    val reportedAt: String?,
    val returnRequiredAt: String?,
    val startedReturnAt: String?
) {
    val numberLabel: String
        get() = nativeOrderNumber(orderNumber)

    val waitingForSupport: Boolean
        get() = status == "reported"

    val canReturnToShop: Boolean
        get() = status == "return_required" || status == "returning"

    val multiStop: Boolean
        get() = returnStopCount > 1

    val currentStopNumber: Int
        get() = (returnedStopCount + 1).coerceAtMost(returnStopCount.coerceAtLeast(1))
}

data class RiderSnapshot(
    val online: Boolean,
    val activeJob: RiderJob?,
    val offeredJob: RiderJob?,
    val marketPickups: List<MarketPickup> = emptyList(),
    val riderProfileId: String? = null,
    val laundry: RiderLaundryState = RiderLaundryState(),
    val bundle: RiderRouteBundleState = RiderRouteBundleState(),
    val profile: RiderProfileInfo? = null,
    val deliveryReturn: RiderDeliveryReturn? = null,
    val nextJob: RiderJob? = null
)


data class RiderPeriodSummary(
    val days: Int,
    val jobs: Int,
    val income: Double,
    val onlineHours: Double,
    val incomePerHour: Double?,
    val cashRealizedIncome: Double = income,
    val pendingPlatformFunding: Double = 0.0,
    val settledPlatformFunding: Double = 0.0
)

data class RiderOfferPerformance(
    val days: Int,
    val offered: Int,
    val accepted: Int,
    val declined: Int,
    val expired: Int,
    val acceptanceRate: Double?,
    val responseRate: Double?,
    val declineRate: Double?,
    val timeoutRate: Double?,
    val averageResponseSeconds: Double?
)

data class RiderRatingSummary(
    val average: Double?,
    val count: Int,
    val distribution: Map<Int, Int> = emptyMap()
)

data class RiderComplimentCount(
    val key: String,
    val count: Int
)

data class RiderComplimentSummary(
    val total: Int,
    val items: List<RiderComplimentCount> = emptyList()
)

data class RiderDemandZone(
    val latitude: Double,
    val longitude: Double,
    val level: Int,
    val windowHours: Int
)

data class RiderSupplyWindow(
    val dayOfWeek: Int,
    val startHour: Int,
    val endHour: Int,
    val level: Int
)

data class RiderSupplyPlan(
    val ready: Boolean,
    val confidence: String,
    val sourceDays: Int,
    val forecast: Boolean,
    val windows: List<RiderSupplyWindow>
)

data class RiderWorkCapabilities(
    val food: Boolean,
    val grocery: Boolean,
    val market: Boolean,
    val express: Boolean,
    val ride: Boolean,
    val bundle: Boolean
)

data class RiderWorkPreferences(
    val autoAccept: Boolean,
    val bundleEnabled: Boolean,
    val services: Set<String>,
    val capabilities: RiderWorkCapabilities
)

data class RiderDestinationPreference(
    val configured: Boolean,
    val enabled: Boolean,
    val label: String?,
    val latitude: Double?,
    val longitude: Double?,
    val updatedAt: String? = null
)

data class RiderMission(
    val id: String,
    val title: String,
    val description: String?,
    val targetJobs: Int,
    val rewardNote: String?,
    val startsAt: String?,
    val endsAt: String?,
    val state: String,
    val progressJobs: Int,
    val completed: Boolean
)

data class RiderReverificationStatus(
    val required: Boolean,
    val requestId: String?,
    val status: String?,
    val reason: String?,
    val requestedAt: String?,
    val submittedAt: String?,
    val reviewedAt: String?,
    val reviewNote: String?
)

data class RiderVehicleInspectionStatus(
    val required: Boolean,
    val requestId: String?,
    val status: String?,
    val reason: String?,
    val requestedAt: String?,
    val submittedAt: String?,
    val reviewedAt: String?,
    val reviewNote: String?
)


data class RiderVehicle(
    val id: String,
    val type: String,
    val name: String?,
    val plate: String,
    val capacityKg: Double?,
    val status: String,
    val selected: Boolean,
    val legacySeed: Boolean,
    val approvedAt: String?,
    val reviewNote: String?
)

data class RiderDocumentStatus(
    val key: String,
    val label: String,
    val vehicleId: String?,
    val vehiclePlate: String?,
    val expiresOn: String?,
    val status: String,
    val daysRemaining: Int?
)

data class RiderDocumentReadiness(
    val blocking: Boolean,
    val items: List<RiderDocumentStatus> = emptyList()
)

data class RiderInsurancePolicy(
    val id: String,
    val coverageType: String,
    val providerName: String,
    val productName: String?,
    val policyNumber: String?,
    val startsOn: String,
    val expiresOn: String,
    val status: String,
    val coverageSummary: String?,
    val supportPhone: String?,
    val supportUrl: String?
)

data class RiderBenefit(
    val id: String,
    val category: String,
    val providerName: String,
    val title: String,
    val description: String?,
    val startsOn: String,
    val expiresOn: String?,
    val actionLabel: String?,
    val actionUrl: String?,
    val supportPhone: String?
)

data class RiderEmergencyContact(
    val configured: Boolean,
    val name: String?,
    val phone: String?,
    val updatedAt: String? = null
)


data class RiderFatigueStatus(
    val online: Boolean,
    val onlineSince: String?,
    val continuousOnlineMinutes: Int,
    val onlineMinutesToday: Int,
    val level: String,
    val medicalDetection: Boolean
)


data class RiderHistoryOrder(
    val id: String,
    val number: String,
    val pickupAddress: String?,
    val deliveryAddress: String?,
    val deliveryFee: Double,
    val completedAt: String?
)
