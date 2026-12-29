package com.queuego.customer

import android.Manifest
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.queuego.shared.QgBg
import com.queuego.shared.QgRed
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Web main preserves a post-login destination only for checkout.
 * Every other protected Guest action authenticates and lands on Home.
 */
internal fun customerGuestPostLoginDestination(route: String): String {
    val root = route.trim().removePrefix("#").trimStart('/').substringBefore('/').substringBefore('?')
    return if (root == "checkout") "checkout" else "home"
}

/**
 * Production web allows anonymous Home/category/search/shop/cart/market/map/promotion browsing.
 * Protected actions route to the same native Customer authentication.
 */
@Composable
internal fun GuestCustomerShell(
    initialScreen: String = "home",
    onLogin: (destination: String) -> Unit
) {
    val api = remember { CustomerApi() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val cartStore = remember { CustomerCartStore(context, "guest") }
    val locationStore = remember { CustomerLocationStore(context) }
    val contentCache = remember(context.applicationContext) {
        CustomerContentCache(context.applicationContext)
    }
    val shopCatalog = remember { CustomerShopCatalog(scope) }
    val rawCatalogState by shopCatalog.state.collectAsState()

    // The picker already saves its unsaved pin/address. Restore its route too,
    // otherwise Android restores the draft under a screen that never remounts.
    // Other routes retain their existing cold-start behavior (e.g. shop needs its row).
    val pickerRouteSaver = remember {
        Saver<String, String>(save = { it.takeIf { route -> route == "location" } },
            restore = { it.takeIf { route -> route == "location" } })
    }
    var screen by rememberSaveable(initialScreen, stateSaver = pickerRouteSaver) {
        mutableStateOf(initialScreen.takeIf { it in setOf("home", "search", "cart", "market", "market-cart", "shopping") } ?: "home")
    }
    var returnScreen by remember { mutableStateOf("home") }
    var category by remember { mutableStateOf("all") }
    var shoppingMode by remember { mutableStateOf("all") }
    com.queuego.shared.QgBannerPage(when (screen) { "category" -> "category_" + category; "shopping" -> "shopping_" + shoppingMode; else -> screen })
    var shops by remember { mutableStateOf<List<CustomerShop>>(emptyList()) }
    var banners by remember { mutableStateOf<List<HomeBanner>>(emptyList()) }
    var serviceBanners by remember { mutableStateOf<Map<String, ServiceBanner>>(emptyMap()) }
    var selectedShop by remember { mutableStateOf<CustomerShop?>(null) }
    val catalogState = rawCatalogState.forShop(selectedShop?.id)
    var cart by remember { mutableStateOf<List<CartLine>>(emptyList()) }
    var location by remember { mutableStateOf<CustomerLocation?>(null) }
    var address by remember { mutableStateOf("") }
    var localStateLoaded by remember { mutableStateOf(false) }
    var locationBusy by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var message by remember { mutableStateOf<String?>(null) }

    DisposableEffect(shopCatalog) { onDispose { shopCatalog.close() } }
    LaunchedEffect(screen) { if (screen != "shop") shopCatalog.close() }
    LaunchedEffect(cartStore, locationStore) {
        val restored = withContext(Dispatchers.IO) {
            cartStore.load() to locationStore.load()
        }
        cart = restored.first
        location = restored.second
        address = restored.second?.address.orEmpty()
        localStateLoaded = true
    }
    LaunchedEffect(cart, localStateLoaded) {
        if (localStateLoaded) withContext(Dispatchers.IO) { cartStore.save(cart) }
    }

    fun refresh(showLoading: Boolean = shops.isEmpty() && banners.isEmpty()) {
        scope.launch {
            if (showLoading) loading = true
            val reuseStaticHome = !showLoading &&
                shops.isNotEmpty() &&
                withContext(Dispatchers.IO) { contentCache.homeFresh() }
            if (reuseStaticHome) {
                loading = false
                return@launch
            }
            try {
                coroutineScope {
                    val shopsDeferred = async { api.loadShopsPublic() }
                    val bannersDeferred = async { api.loadHomeBannersPublic() }
                    val serviceBannersDeferred = async { api.loadServiceBannersPublic() }
                    val freshShops = shopsDeferred.await()
                    val freshBanners = bannersDeferred.await()
                    val freshServiceBanners = serviceBannersDeferred.await()
                    shops = freshShops
                    banners = freshBanners
                    serviceBanners = freshServiceBanners
                    withContext(Dispatchers.IO) {
                        contentCache.writeHome(freshShops, freshBanners, freshServiceBanners)
                    }
                }
                message = null
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                if (shops.isEmpty() && banners.isEmpty()) {
                    message = failure.message ?: "โหลดข้อมูลไม่สำเร็จ"
                }
            } finally {
                loading = false
            }
        }
    }

    LaunchedEffect(contentCache) {
        val cached = withContext(Dispatchers.IO) { contentCache.readHome() }
        if (cached != null) {
            shops = cached.shops
            banners = cached.banners
            serviceBanners = cached.serviceBanners
            loading = false
        }
        refresh(showLoading = cached == null)
    }

    val permission = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        if (grants.values.any { it }) {
            val point = lastKnownLocation(context)
            if (point != null) {
                location = CustomerLocation(point.first, point.second, address)
                message = "ใช้ตำแหน่งปัจจุบันแล้ว"
            } else {
                message = "ยังอ่านตำแหน่ง GPS ไม่ได้"
            }
        } else {
            message = "กรุณาอนุญาตตำแหน่งเพื่อเลือกพื้นที่จัดส่ง"
        }
    }

    fun gps() {
        if (hasLocation(context)) {
            val point = lastKnownLocation(context)
            if (point != null) {
                location = CustomerLocation(point.first, point.second, address)
                message = "ใช้ตำแหน่งปัจจุบันแล้ว"
            } else {
                message = "ยังอ่านตำแหน่ง GPS ไม่ได้"
            }
        } else {
            permission.launch(
                arrayOf(
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                )
            )
        }
    }

    fun openShop(shop: CustomerShop, from: String) {
        if (shop.category.lowercase() == "laundry") {
            onLogin(customerGuestPostLoginDestination("laundry"))
            return
        }
        returnScreen = from
        selectedShop = shop
        screen = "shop"
        if (shop.category == "grocery") {
            shopCatalog.openGroceryCached(
                shopId = shop.id,
                loadCached = { withContext(Dispatchers.IO) { contentCache.readProducts(shop.id) } },
                loadCachedCategories = { withContext(Dispatchers.IO) { contentCache.readGroceryCategories(shop.id) } },
                loadCategories = {
                    val cachedCategories = withContext(Dispatchers.IO) { contentCache.readGroceryCategories(shop.id) }
                    val cacheFresh = withContext(Dispatchers.IO) { contentCache.groceryCategoriesFresh(shop.id) }
                    if (cachedCategories.isNotEmpty() && cacheFresh) cachedCategories
                    else api.loadGroceryCategories(null, shop.id)
                },
                fetchPage = { category, offset -> api.loadGroceryPage(null, shop.id, category, offset) },
                persistCategories = { rows -> withContext(Dispatchers.IO) { contentCache.writeGroceryCategories(shop.id, rows) } },
                persist = { rows -> withContext(Dispatchers.IO) { contentCache.writeProducts(shop.id, rows) } }
            )
        } else {
            shopCatalog.openCached(
                shopId = shop.id,
                loadCached = {
                    withContext(Dispatchers.IO) { contentCache.readProducts(shop.id) }
                },
                fetch = {
                    val cachedProducts = withContext(Dispatchers.IO) { contentCache.readProducts(shop.id) }
                    val cacheFresh = withContext(Dispatchers.IO) { contentCache.productsFresh(shop.id) }
                    if (cachedProducts.isNotEmpty() && cacheFresh) cachedProducts
                    else api.loadProductsPublic(shop.id)
                },
                persist = { rows ->
                    withContext(Dispatchers.IO) { contentCache.writeProducts(shop.id, rows) }
                }
            )
        }
    }

    fun openBannerLink(raw: String) {
        val value = raw.trim()
        if (value.isBlank()) return
        if (value.startsWith("#")) {
            val route = value.removePrefix("#").trim().trimStart('/')
            when {
                route.isBlank() || route == "home" -> screen = "home"
                route == "search" -> screen = "search"
                route == "cart" -> screen = "cart"
                route in setOf("orders", "laundry", "checkout", "ride", "express") ->
                    onLogin(customerGuestPostLoginDestination(route))
                route == "map" -> screen = "location"
                route == "market" || route == "market-cart" -> screen = route
                route == "promotion" -> screen = "promotion"
                route == "shopping" -> {
                    shoppingMode = "all"
                    screen = "shopping"
                }
                route.startsWith("shopping/") -> {
                    shoppingMode = route.substringAfter("shopping/").substringBefore('/').ifBlank { "all" }
                    screen = "shopping"
                }
                route in setOf("food", "cafe", "grocery") -> {
                    category = route
                    screen = "category"
                }
                route.startsWith("shop/") -> {
                    val id = route.substringAfter("shop/").substringBefore('/')
                    shops.find { it.id == id }?.let { openShop(it, "home") }
                }
                else -> onLogin(customerGuestPostLoginDestination(route))
            }
            return
        }
        if (value.startsWith("https://", true) || value.startsWith("http://", true)) {
            runCatching {
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(value)))
            }.onFailure { message = "เปิดลิงก์ไม่สำเร็จ" }
        }
    }

    BackHandler(screen != "home") {
        screen = when {
            screen == "market-cart" -> "market"
            screen == "shop" -> returnScreen
            screen == "shopping" && shoppingMode != "all" -> {
                shoppingMode = "all"
                "shopping"
            }
            else -> "home"
        }
        if (screen != "shop") selectedShop = null
    }

    Scaffold(
        containerColor = QgBg,
        bottomBar = {
            CustomerBottomNavigation(screen, cart.sumOf { it.quantity }) { target ->
                when (target) {
                    "orders" -> onLogin(customerGuestPostLoginDestination("orders"))
                    else -> screen = target
                }
            }
        }
    ) { insets ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(insets).consumeWindowInsets(insets).imePadding()
                .background(QgBg)
        ) {
            GuestCustomerTopBar(
                home = screen == "home",
                onHome = { screen = "home" },
                onLogin = { onLogin("home") }
            )
            if (!message.isNullOrBlank()) {
                Text(
                    message!!,
                    color = if (message!!.contains("แล้ว")) QgRed else MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 5.dp),
                    style = MaterialTheme.typography.bodySmall
                )
            }

            when (screen) {
                "home" -> CustomerHome(
                    loading = loading,
                    banners = banners,
                    location = location,
                    deliveryAddress = address,
                    shops = shops,
                    onLocation = { screen = "location" },
                    onSearch = { screen = "search" },
                    onCategory = { selected ->
                        when (selected) {
                            "ride" -> onLogin(customerGuestPostLoginDestination("ride"))
                            "market" -> screen = "market"
                            "laundry" -> onLogin(customerGuestPostLoginDestination("laundry"))
                            "shopping" -> {
                                shoppingMode = "all"
                                screen = "shopping"
                            }
                            else -> {
                                category = selected
                                screen = "category"
                            }
                        }
                    },
                    onShop = { openShop(it, "home") },
                    onBannerLink = ::openBannerLink
                )

                "search" -> CustomerSearchScreen(
                    shops = shops,
                    location = location,
                    onBack = { screen = "home" },
                    onOpenShop = { openShop(it, "search") }
                )

                "location" -> CustomerLocationPickerScreen(
                    location = location,
                    address = address,
                    busy = locationBusy,
                    searchPlaces = { query -> api.searchPlaces(query) },
                    resolveAddress = { lat, lng -> api.reverseGeocode(lat, lng) },
                    onSave = { picked ->
                        if (!locationBusy) {
                            locationBusy = true
                            scope.launch {
                                try {
                                    locationStore.save(picked)
                                    location = picked
                                    address = picked.address
                                    message = "บันทึกที่อยู่ในเครื่องแล้ว"
                                    screen = "home"
                                } catch (failure: CancellationException) { throw failure }
                                catch (failure: Exception) { message = failure.message ?: "บันทึกที่อยู่ไม่สำเร็จ" }
                                finally { locationBusy = false }
                            }
                        }
                    },
                    onBack = { screen = "home" }
                )

                "category" -> ServiceCategoryScreen(
                    loading = loading,
                    category = category,
                    serviceBanner = serviceBanners[category],
                    shops = shops,
                    location = location,
                    onBack = {
                        category = "all"
                        screen = "home"
                    },
                    onShop = { openShop(it, "category") },
                    onBannerLink = ::openBannerLink
                )

                "shopping" -> CustomerShoppingScreen(
                    loading = loading,
                    mode = shoppingMode,
                    serviceBanners = serviceBanners,
                    shops = shops,
                    location = location,
                    onBack = {
                        if (shoppingMode == "all") screen = "home"
                        else shoppingMode = "all"
                    },
                    onMode = { shoppingMode = it },
                    onShop = { openShop(it, "shopping") },
                    onBannerLink = ::openBannerLink
                )

                "shop" -> ShopScreen(
                    auth = null,
                    shop = selectedShop,
                    products = catalogState.products,
                    cart = cart,
                    productsLoading = catalogState.loading,
                    productsError = catalogState.error,
                    groceryPaging = catalogState.grocery,
                    onGroceryCategory = shopCatalog::selectGroceryCategory,
                    onGroceryMore = shopCatalog::loadGroceryMore,
                    onRetryProducts = { selectedShop?.let { openShop(it, returnScreen) } },
                    onBack = { screen = returnScreen },
                    onAdd = { product ->
                        val currentShop = cart.firstOrNull()?.product?.shopId
                        if (currentShop != null && currentShop != product.shopId) {
                            message = "หนึ่งตะกร้าสั่งได้จากร้านเดียว กรุณาสั่งร้านเดิมให้เสร็จก่อน"
                        } else {
                            val existing = cart.find { it.product.id == product.id }
                            cart = if (existing == null) cart + CartLine(product, 1)
                            else cart.map {
                                if (it.product.id == product.id)
                                    it.copy(quantity = (it.quantity + 1).coerceAtMost(99))
                                else it
                            }
                            message = "เพิ่มลงตะกร้าแล้ว"
                        }
                    },
                    onCart = { screen = "cart" },
                    onRequireLogin = { onLogin(customerGuestPostLoginDestination("shop-action")) }
                )

                "cart" -> CustomerCartScreen(
                    cart = cart,
                    busy = false,
                    checkoutPending = false,
                    onBack = { screen = "home" },
                    onMinus = { id ->
                        cart = cart.mapNotNull {
                            if (it.product.id != id) it
                            else if (it.quantity <= 1) null else it.copy(quantity = it.quantity - 1)
                        }
                    },
                    onPlus = { id ->
                        cart = cart.map {
                            if (it.product.id == id)
                                it.copy(quantity = (it.quantity + 1).coerceAtMost(99))
                            else it
                        }
                    },
                    onRemove = { id -> cart = cart.filterNot { it.product.id == id } },
                    onCheckout = { onLogin(customerGuestPostLoginDestination("checkout")) }
                )

                "market", "market-cart" -> MarketNativeScreen(
                    cartPage = screen == "market-cart",
                    onOpenCart = { screen = "market-cart" },
                    onBrowse = { screen = "market" },
                    auth = null,
                    location = location,
                    address = address,
                    onAddress = {
                        address = it
                        location = location?.copy(address = it)
                    },
                    onGps = ::gps,
                    serviceBanner = serviceBanners["market"],
                    onBack = { screen = "home" },
                    onDone = { _ -> screen = "home" },
                    onRequireLogin = { onLogin(customerGuestPostLoginDestination("market-submit")) },
                    onBannerLink = ::openBannerLink
                )

                "promotion" -> CustomerPromotionScreen(
                    onBack = { screen = "home" },
                    onOpenShop = { shopId ->
                        shops.find { it.id == shopId }?.let { openShop(it, "promotion") }
                    }
                )

                else -> screen = "home"
            }
        }
    }
}

@Composable
private fun GuestCustomerTopBar(
    home: Boolean,
    onHome: () -> Unit,
    onLogin: () -> Unit
) {
    Column(Modifier.fillMaxWidth().background(Color(0xF0FFFFFF))) {
        Row(
            Modifier.fillMaxWidth().padding(
                horizontal = if (home) 16.dp else 12.dp,
                vertical = if (home) 10.dp else 6.dp
            ),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(Modifier.clickable(onClick = onHome), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Queue",
                    color = Color(0xFF17191D),
                    fontSize = 18.sp,
                    lineHeight = 22.sp,
                    letterSpacing = (-0.4).sp,
                    fontWeight = FontWeight.ExtraBold
                )
                Text(
                    "Go",
                    color = QgRed,
                    fontSize = 18.sp,
                    lineHeight = 22.sp,
                    letterSpacing = (-0.4).sp,
                    fontWeight = FontWeight.ExtraBold
                )
            }
            Spacer(Modifier.weight(1f))
            Text(
                "เข้าสู่ระบบ",
                color = QgRed,
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(onClick = onLogin)
                    .padding(horizontal = 8.dp, vertical = 8.dp)
            )
        }
        HorizontalDivider(thickness = 1.dp, color = Color(0x0D000000))
    }
}
