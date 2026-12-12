package com.queuego.shared

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NativeCustomerRegistrationTest {
    private fun form(email: String? = null) = NativeCustomerRegistration(
        " ลูกค้าทดสอบ ", "0812345678", email, "GoodPassword12!", "GoodPassword12!", 14.99, 103.10)
    private fun enqueuePhonePreflight(server: MockWebServer) {
        server.enqueue(MockResponse().setBody("""{"external":{"phone":true},"phone_autoconfirm":true,"disable_signup":false}"""))
        server.enqueue(MockResponse().setBody("true"))
    }
    private suspend fun failure(block: suspend () -> Unit): Exception {
        try { block() } catch (error: Exception) { return error }
        throw AssertionError("Expected failure")
    }

    @Test fun numericTenDigitPasswordAcceptedAcrossCustomerAndMerchantRegistration() {
        val numeric = "0123456789"
        form().copy(password = numeric, confirmation = numeric).validate()
        NativeMerchantRegistration("เจ้าของร้าน", "ร้านทดสอบ", "food", emptySet(),
            "0812345678", numeric, numeric, true, true, null).validate()
        assertTrue(isNativeStrongPassword(numeric))
        assertTrue(isNativeStrongPassword("GoodPassword12!"))
        assertFalse(isNativeStrongPassword("123456789"))
        assertFalse(isNativeStrongPassword("          "))
        assertThrows(IllegalArgumentException::class.java) {
            form().copy(password = numeric, confirmation = "9876543210").validate()
        }
    }

    @Test fun invalidInputsCannotSendSignup() = runBlocking {
        val server = MockWebServer(); server.start()
        try {
            val api = NativeAuthApi(server.url("/").toString())
            listOf(form().copy(name = " "), form().copy(password = "weak"),
                form().copy(confirmation = "mismatch"), form().copy(latitude = Double.NaN),
                form().copy(longitude = 181.0), form(email = "invalid"), form().copy(phone = "123"),
                form().copy(phone = "812345678"), form().copy(phone = "08123456789"),
                form().copy(phone = "0812345678@example.com"))
                .forEach { invalid -> assertTrue(failure { api.registerCustomer(invalid, "device") } is IllegalArgumentException) }
            assertEquals(0, server.requestCount)
        } finally { server.shutdown() }
    }

    @Test fun signupUsesProductionMetadataThenAuthorizesActualCustomer() = runBlocking {
        for (email in listOf(null, "customer@example.com")) {
            val server = MockWebServer(); server.start()
            try {
                if (email == null) enqueuePhonePreflight(server)
                server.enqueue(MockResponse().setBody("""{"user":{"id":"auth-id"}}"""))
                server.enqueue(MockResponse().setBody("""{"access_token":"token","refresh_token":"refresh","user":{"id":"auth-id"}}"""))
                server.enqueue(MockResponse().setBody("""[{"id":"user-id","role":"customer","status":"active","name":"ลูกค้า"}]"""))
                server.enqueue(MockResponse().setBody("true"))
                val result = NativeAuthApi(server.url("/").toString()).registerCustomer(form(email).copy(phone = "081-234 5678"), "device")
                assertEquals("customer", result.user.role)
                if (email == null) {
                    assertEquals("/auth/v1/settings", server.takeRequest().path)
                    assertEquals("/rest/v1/rpc/queuego_phone_signup_ready", server.takeRequest().path)
                }
                val signup = server.takeRequest()
                assertEquals("/auth/v1/signup", signup.path)
                assertNull(signup.getHeader("Authorization"))
                val body = JSONObject(signup.body.readUtf8())
                if (email == null) {
                    assertEquals("+66812345678", body.getString("phone"))
                    assertFalse(body.has("email"))
                } else assertEquals(email, body.getString("email"))
                val metadata = body.getJSONObject("data")
                assertEquals("customer", metadata.getString("role"))
                assertEquals("ลูกค้าทดสอบ", metadata.getString("name"))
                assertEquals(14.99, metadata.getDouble("latitude"), 0.0001)
                assertEquals(103.10, metadata.getDouble("longitude"), 0.0001)
                val login = server.takeRequest()
                assertEquals("/auth/v1/token?grant_type=password", login.path)
                val loginBody = JSONObject(login.body.readUtf8())
                if (email == null) assertEquals("+66812345678", loginBody.getString("phone"))
                else assertEquals(email, loginBody.getString("email"))
                assertEquals("Bearer token", server.takeRequest().getHeader("Authorization"))
                assertEquals("/rest/v1/rpc/claim_active_session", server.takeRequest().path)
                assertEquals(if (email == null) 6 else 4, server.requestCount)
            } finally { server.shutdown() }
        }
    }

    @Test fun createdAccountNeverReplaysSignupWhenLoginFails() = runBlocking {
        val server = MockWebServer(); server.start()
        try {
            enqueuePhonePreflight(server)
            server.enqueue(MockResponse().setBody("""{"user":{"id":"auth-id"}}"""))
            server.enqueue(MockResponse().setResponseCode(503).setBody("""{"message":"unavailable"}"""))
            assertTrue(failure { NativeAuthApi(server.url("/").toString()).registerCustomer(form(), "device") }
                is NativeCustomerSignupCompletedException)
            assertEquals(4, server.requestCount)
        } finally { server.shutdown() }
    }

    @Test fun ambiguousSignupDoesNotClaimSuccessOrAttemptLogin() = runBlocking {
        val server = MockWebServer(); server.start()
        try {
            enqueuePhonePreflight(server)
            server.enqueue(MockResponse().setResponseCode(503).setBody("""{"message":"unavailable"}"""))
            assertTrue(failure { NativeAuthApi(server.url("/").toString()).registerCustomer(form(), "device") }
                is NativeCustomerSignupUncertainException)
            assertEquals(3, server.requestCount)
        } finally { server.shutdown() }
    }

    @Test fun existingAccountSignupRejectionRemainsAuthoritative() = runBlocking {
        val server = MockWebServer(); server.start()
        try {
            enqueuePhonePreflight(server)
            server.enqueue(MockResponse().setResponseCode(422).setBody("""{"message":"already registered"}"""))
            assertTrue(failure { NativeAuthApi(server.url("/").toString()).registerCustomer(form(), "device") }
                is NativeAuthHttpException)
            assertEquals(3, server.requestCount)
        } finally { server.shutdown() }
    }

    @Test fun signupCannotAuthorizePendingOrWrongRoleAccount() = runBlocking {
        for ((role, status) in listOf("customer" to "pending", "shop" to "active")) {
            val server = MockWebServer(); server.start()
            try {
                enqueuePhonePreflight(server)
                server.enqueue(MockResponse().setBody("{}"))
                server.enqueue(MockResponse().setBody("""{"access_token":"token","user":{"id":"auth-id"}}"""))
                server.enqueue(MockResponse().setBody("""[{"id":"user-id","role":"$role","status":"$status"}]"""))
                assertTrue(failure { NativeAuthApi(server.url("/").toString()).registerCustomer(form(), "device") }
                    is NativeCustomerSignupCompletedException)
                assertEquals(5, server.requestCount)
            } finally { server.shutdown() }
        }
    }
    @Test fun phoneProviderAndDuplicateGuardMustBeReadyBeforeAnySignup() = runBlocking {
        for ((config, guard) in listOf(
            """{"external":{"phone":false},"phone_autoconfirm":true,"disable_signup":false}""" to null,
            """{"external":{"phone":true},"phone_autoconfirm":false,"disable_signup":false}""" to null,
            """{"external":{"phone":true},"phone_autoconfirm":true,"disable_signup":false}""" to false
        )) {
            val server = MockWebServer(); server.start()
            try {
                server.enqueue(MockResponse().setBody(config))
                if (guard != null) server.enqueue(MockResponse().setBody(guard.toString()))
                assertTrue(failure { NativeAuthApi(server.url("/").toString()).registerCustomer(form(), "device") } is IllegalArgumentException)
                assertEquals(if (guard == null) 1 else 2, server.requestCount)
                assertEquals("/auth/v1/settings", server.takeRequest().path)
            } finally { server.shutdown() }
        }
    }

    @Test fun existingPhoneAliasStillAuthenticatesAfterAuthoritativeNativeRejection() {
        val attempts = mutableListOf<JSONObject>()
        val result = queueGoPasswordGrant("081-234 5678", "legacy-password",
            mayFallback = { it is NativeAuthHttpException &&
                queueGoMayUseLegacyPhoneGrant(it.statusCode, it.errorCode) },
            request = { body ->
                attempts += body
                if (attempts.size == 1) throw NativeAuthHttpException(400, "invalid credentials", "invalid_credentials")
                JSONObject().put("access_token", "test-token")
            })
        assertEquals("+66812345678", attempts[0].getString("phone"))
        assertEquals("0812345678@auth.queuetech.local", attempts[1].getString("email"))
        assertEquals("test-token", result.getString("access_token"))
        assertFalse(queueGoMayUseLegacyPhoneGrant(429, "invalid_credentials"))
        assertFalse(queueGoMayUseLegacyPhoneGrant(503, "invalid_credentials"))
        assertFalse(queueGoMayUseLegacyPhoneGrant(400, "phone_not_confirmed"))
    }
}

class NativeMerchantRegistrationTest {
    private fun form(
        category: String = "food",
        shopping: Set<String> = emptySet(),
        market: NativeMerchantMarketRegistration? = null
    ) = NativeMerchantRegistration(
        "เจ้าของร้าน", "ร้านทดสอบ", category, shopping, "0812345678",
        "GoodPassword12!", "GoodPassword12!", true, true, market
    )

    @Test fun merchantValidationMatchesProductionRegistrationRules() {
        listOf(
            form().copy(shopName = " "),
            form().copy(phone = "123"),
            form().copy(password = "weak"),
            form().copy(confirmation = "different"),
            form().copy(truthConfirmed = false),
            form("shopping"),
            form("market")
        ).forEach { invalid ->
            assertThrows(IllegalArgumentException::class.java) { invalid.validate() }
        }
        form("shopping", setOf("computer_it", "toys")).validate()
        form(
            "market",
            market = NativeMerchantMarketRegistration(
                14.99, 103.10, "market-id", "A12", "ผัก", null, true, true
            )
        ).validate()
    }

    @Test fun merchantDistanceAndRadiusUseRealCoordinates() {
        val distance = nativeDistanceKm(14.99, 103.10, 14.9901, 103.1001)
        assertTrue(distance > 0)
        assertTrue(
            NativeRegistrationMarket(
                "id", "ตลาด", null, "บุรีรัมย์", null, null,
                14.9901, 103.1001, 3.0, distance
            ).selectable
        )
    }
}

