package com.queuego.shared

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp

/** Controlled by the caller's acknowledged state; never stores business preferences. */
@Composable
fun QgSwitch(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true
) {
    val available = enabled && onCheckedChange != null
    val thumbOffset by animateDpAsState(if (checked) 9.dp else (-9).dp, tween(160), label = "switchThumb")
    Box(
        modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            .toggleable(value = checked, enabled = available, role = Role.Switch,
                onValueChange = { onCheckedChange?.invoke(it) }),
        contentAlignment = Alignment.Center
    ) {
        Box(Modifier.size(width = 46.dp, height = 28.dp)
            .alpha(if (available) 1f else 0.45f)
            .background(if (checked) QgRed else Color(0xFFD7D9DE), RoundedCornerShape(14.dp)),
            contentAlignment = Alignment.Center) {
            Box(Modifier.offset(x = thumbOffset).size(22.dp).background(Color.White, CircleShape))
        }
    }
}
