package com.queuego.rider

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import com.queuego.shared.QgBannerPage
import com.queuego.shared.QgRemoteImage
import com.queuego.shared.qgManagedLoginBackground
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val AuthInk = Color(0xFF17171B)
private val AuthRed = Color(0xFFE6002D)
private val AuthMuted = Color(0xFF77747B)

private fun authText(size: Int, height: Int, weight: FontWeight = FontWeight.Normal) = TextStyle(
    fontSize = size.sp, lineHeight = height.sp, fontWeight = weight,
    color = AuthInk, platformStyle = PlatformTextStyle(includeFontPadding = false)
)

/** Queue Rider auth: one centered branded login group on every supported Android viewport. */
@Composable
internal fun RiderLoginScreen(
    modifier: Modifier,
    busy: Boolean,
    error: String?,
    onLogin: (String, String) -> Unit,
    onRegister: () -> Unit
) {
    QgBannerPage("login")
    val managedBackground = qgManagedLoginBackground("rider")
    var identifier by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var validation by remember { mutableStateOf<String?>(null) }
    val submit = {
        if (!busy) {
            if (identifier.isBlank() || password.isBlank()) {
                validation = "กรุณากรอกอีเมลหรือเบอร์โทรและรหัสผ่าน"
            } else {
                validation = null
                onLogin(identifier.trim(), password)
            }
        }
    }
    BoxWithConstraints(modifier.fillMaxSize().imePadding().drawWithCache {
        // CSS linear-gradient(160deg); preserve the 54% colour stop.
        val direction = Offset(0.34202015f, 0.9396926f)
        val length = size.width * direction.x + size.height * direction.y
        val center = Offset(size.width / 2f, size.height / 2f)
        val brush = Brush.linearGradient(
            0f to Color.White, .54f to Color(0xFFFFF7F8), 1f to Color(0xFFFCE7EC),
            start = center - direction * (length / 2f),
            end = center + direction * (length / 2f)
        )
        onDrawBehind { drawRect(brush) }
    }) {
        Image(painterResource(R.drawable.rider_login_background), null,
            Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        if (managedBackground != null) QgRemoteImage(managedBackground, Modifier.fillMaxSize(),
            fallback = "", cornerRadius = 0.dp, showFallback = false, maxDecodeSide = 2048)
        Box(Modifier.fillMaxSize().background(Color(0x660C1118)))
        val wide = maxWidth > 800.dp
        val card: @Composable () -> Unit = {
            Surface(
                modifier = Modifier.widthIn(max = if (wide) 480.dp else 430.dp).fillMaxWidth(),
                color = Color.Transparent
            ) {
                Column(Modifier.padding(28.dp)) {
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Image(painterResource(R.mipmap.ic_queuego_launcher), null, Modifier.size(64.dp))
                    }
                    Spacer(Modifier.height(14.dp))
                    Text("เข้าสู่ระบบ", style = authText(29, 44, FontWeight.Bold), color = Color.White,
                        modifier = Modifier.align(Alignment.CenterHorizontally))
                    Spacer(Modifier.height(6.dp))
                    Text("ใช้เบอร์โทรศัพท์หรืออีเมลที่สมัครไว้", style = authText(12, 18), color = Color.White,
                        modifier = Modifier.align(Alignment.CenterHorizontally))
                    Spacer(Modifier.height(20.dp))
                    LoginField("เบอร์โทรศัพท์ / อีเมล", "0812345678", identifier,
                        { identifier = it; validation = null }, false, busy, submit)
                    Spacer(Modifier.height(13.dp))
                    LoginField("รหัสผ่าน", "รหัสผ่าน", password,
                        { password = it; validation = null }, true, busy, submit)
                    Spacer(Modifier.height(13.dp))
                    val message = validation ?: error
                    if (message != null) {
                        Text(message, style = authText(11, 17), color = Color(0xFFB4233D),
                            modifier = Modifier.fillMaxWidth().background(Color(0xFFFFF0F3), RoundedCornerShape(12.dp)).padding(horizontal = 12.dp, vertical = 10.dp))
                        Spacer(Modifier.height(10.dp))
                    }
                    Button(onClick = submit, enabled = !busy,
                        modifier = Modifier.fillMaxWidth().height(52.dp),
                        shape = RoundedCornerShape(18.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFF04455), disabledContainerColor = Color(0x73F04455), disabledContentColor = Color.White)) {
                        if (busy) CircularProgressIndicator(Modifier.size(20.dp), color = Color.White, strokeWidth = 2.dp)
                        else Text("เข้าสู่ระบบ", style = authText(15, 23, FontWeight.Black), color = Color.White)
                    }
                    Spacer(Modifier.height(10.dp))
                    OutlinedButton(
                        onClick = onRegister,
                        enabled = !busy, modifier = Modifier.fillMaxWidth().height(52.dp),
                        shape = RoundedCornerShape(18.dp), border = BorderStroke(1.dp, Color(0xFFF3C7D1)),
                        colors = ButtonDefaults.outlinedButtonColors(containerColor = Color.White, contentColor = AuthRed)
                    ) { Text("สมัครเป็นไรเดอร์", style = authText(15, 23, FontWeight.Black), color = AuthRed) }
                    Spacer(Modifier.height(16.dp))
                    Text("Queue Rider", style = authText(12, 18), color = Color.White, modifier = Modifier.align(Alignment.CenterHorizontally))
                }
            }
        }
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(
                    horizontal = if (wide) 32.dp else 17.dp,
                    vertical = if (wide) 32.dp else 24.dp
                ),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            card()
        }
    }
}

@Composable
private fun LoginField(label: String, placeholder: String, value: String, change: (String) -> Unit, secret: Boolean, busy: Boolean, submit: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    Column {
        Text(label, style = authText(11, 17, FontWeight(850)), color = Color.White)
        Spacer(Modifier.height(7.dp))
        BasicTextField(value, change, enabled = !busy, singleLine = true,
            textStyle = authText(16, 24).copy(color = Color.White), cursorBrush = androidx.compose.ui.graphics.SolidColor(AuthRed),
            visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else KeyboardType.Email, imeAction = if (secret) ImeAction.Done else ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = { focus.moveFocus(FocusDirection.Down) }, onDone = { submit() }),
            modifier = Modifier.fillMaxWidth().height(50.dp).onFocusChanged { focused = it.isFocused }
                .background(Color(0x55242B35), RoundedCornerShape(15.dp))
                .border(1.dp, if (focused) Color(0xFFE6002D) else Color(0xFFB9BEC5), RoundedCornerShape(15.dp)),
            decorationBox = { inner -> Box(Modifier.fillMaxSize().padding(horizontal = 14.dp), contentAlignment = Alignment.CenterStart) {
                if (value.isEmpty()) Text(placeholder, style = authText(16, 24), color = Color(0xFFE2E4E8))
                inner()
            } }
        )
    }
}
