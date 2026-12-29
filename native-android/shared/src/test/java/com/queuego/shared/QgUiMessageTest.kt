package com.queuego.shared

import org.junit.Assert.assertEquals
import org.junit.Test

class QgUiMessageTest {
    @Test fun technicalDetailsRemainOutOfUserCopy() {
        val fallback = "โหลดข้อมูลไม่สำเร็จ กรุณาลองอีกครั้ง"
        assertEquals(fallback, queueGoSafeMessage("Could not find function public.rpc in schema cache", fallback))
        assertEquals(fallback, queueGoSafeMessage("เกิดข้อผิดพลาด SQL public.orders", fallback))
        assertEquals(fallback, queueGoSafeMessage(null, fallback))
        assertEquals("สินค้าหมดสต็อก", queueGoSafeMessage("สินค้าหมดสต็อก", fallback))
    }
}
