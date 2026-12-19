import { INITIAL_DISHES, INITIAL_PROMOTIONS, RESTAURANT_INFO } from "../data/initialData";
import { supabase, isSupabaseConfigured } from "./supabase";
import { DEFAULT_DELIVERY_RATES, DEFAULT_MAX_DELIVERY_KM, DEFAULT_FREE_DELIVERY_MIN } from "./delivery";
import { getLoyaltyCard, upsertLoyaltyCard } from "./loyalty";

const DISHES_KEY = "tierra_querida_dishes";
const USERS_KEY = "tierra_querida_users";
const ORDERS_KEY = "tierra_querida_orders";
const SESSION_KEY = "tierra_querida_session";
const PROMOTIONS_KEY = "tierra_querida_promos";
const LOCKED_KEY = "tierra_querida_locked";
const INFO_KEY = "tierra_querida_info";
const DELIVERY_RATES_KEY = "tierra_querida_delivery_rates";

export const isSiteLocked = () => {
  return localStorage.getItem(LOCKED_KEY) === "true";
};

export const setSiteLocked = (locked) => {
  localStorage.setItem(LOCKED_KEY, locked ? "true" : "false");
};

// Mutaciones desde el panel de administración reactivadas
export const ADMIN_MUTATIONS_FROZEN = false;

// Helpers to read/write from localStorage
const read = (key, defaultValue) => {
  const data = localStorage.getItem(key);
  return data ? JSON.parse(data) : defaultValue;
};

const write = (key, value) => {
  localStorage.setItem(key, JSON.stringify(value));
};

// Initialize DB
export const initDB = () => {
  if (!localStorage.getItem(DISHES_KEY)) {
    write(DISHES_KEY, INITIAL_DISHES);
  } else {
    // Migration: Update existing dishes to optimized WebP image paths and inject new dishes
    try {
      const dishes = read(DISHES_KEY, []);
      let updated = false;

      // 1. Update image paths for existing dishes to reliable lightweight WebP
      dishes.forEach((d) => {
        const matchingInitial = INITIAL_DISHES.find(init => init.id === d.id);
        if (matchingInitial && matchingInitial.image) {
          // If the current image is an old PNG/JPEG with spaces or missing, update to WebP
          if (!d.image || d.image.endsWith(".PNG") || d.image.endsWith(".jpeg") || d.image.includes(" ")) {
            d.image = matchingInitial.image;
            updated = true;
          }
        }
      });
      
      // 2. Inject new dishes added to INITIAL_DISHES (e.g. natural juices) that don't exist in localStorage
      INITIAL_DISHES.forEach(initialDish => {
        const exists = dishes.some(d => d.id === initialDish.id);
        if (!exists) {
          dishes.push(initialDish);
          updated = true;
        }
      });
      
      if (updated) {
        write(DISHES_KEY, dishes);
      }
    } catch (e) {
      console.error("Error migrating dishes in localStorage:", e);
    }
  }
  
  // Set up default users
  const defaultUsers = [
    {
      email: "admin",
      password: "123",
      name: "Administrador Tierra Querida",
      role: "admin",
      phone: "+971568460179",
      address: "Business Bay, Dubai"
    },
    {
      email: "cliente@test.com",
      password: "cliente123",
      name: "Carlos Gómez",
      role: "customer",
      phone: "+971501234567",
      address: "Downtown Dubai, Tower B, Apt 902"
    }
  ];

  if (!localStorage.getItem(USERS_KEY)) {
    write(USERS_KEY, defaultUsers);
  } else {
    // Migration: ensure admin credentials are forced to "admin" and "123"
    try {
      const users = read(USERS_KEY, []);
      let updatedUsers = false;
      const adminIdx = users.findIndex(u => u.role === "admin");
      if (adminIdx !== -1) {
        if (users[adminIdx].email !== "admin" || users[adminIdx].password !== "123") {
          users[adminIdx].email = "admin";
          users[adminIdx].password = "123";
          users[adminIdx].name = "Administrador Tierra Querida";
          updatedUsers = true;
        }
      } else {
        users.push({
          email: "admin",
          password: "123",
          name: "Administrador Tierra Querida",
          role: "admin",
          phone: "+971568460179",
          address: "Business Bay, Dubai"
        });
        updatedUsers = true;
      }

      // Also clean up any other users that might have old admin email to avoid conflicts
      const cleanedUsers = users.filter((u, idx) => u.role !== "admin" || idx === users.findIndex(x => x.role === "admin"));

      if (updatedUsers || cleanedUsers.length !== users.length) {
        write(USERS_KEY, cleanedUsers);
      }
    } catch (e) {
      console.error("Error migrating admin user credentials:", e);
    }
  }

  if (!localStorage.getItem(PROMOTIONS_KEY)) {
    write(PROMOTIONS_KEY, INITIAL_PROMOTIONS);
  }

  if (!localStorage.getItem(INFO_KEY)) {
    write(INFO_KEY, RESTAURANT_INFO);
  }
};

// Image compression helper to prevent large payload issues
export const compressImage = (file, maxWidth = 800, maxHeight = 800, quality = 0.75) => {
  return new Promise((resolve) => {
    if (!file || file.size < 50000 || file.type === "image/svg+xml") {
      resolve(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > maxWidth || height > maxHeight) {
          if (width > height) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          } else {
            width = Math.round((width * maxHeight) / height);
            height = maxHeight;
          }
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob(
          (blob) => {
            if (blob) {
              const compressedFile = new File([blob], file.name.replace(/\.[^/.]+$/, ".jpg"), {
                type: "image/jpeg",
                lastModified: Date.now(),
              });
              resolve(compressedFile);
            } else {
              resolve(file);
            }
          },
          "image/jpeg",
          quality
        );
      };
      img.onerror = () => resolve(file);
      img.src = event.target.result;
    };
    reader.onerror = () => resolve(file);
    reader.readAsDataURL(file);
  });
};

// Database Sync & Seed Helpers
export const uploadRestaurantImage = async (file) => {
  let imageToUpload = file;
  try {
    imageToUpload = await compressImage(file, 800, 800, 0.75);
  } catch (e) {
    console.warn("Compression fallback error, using original file:", e);
  }

  if (isSupabaseConfigured) {
    try {
      const fileName = `${Date.now()}-${Math.random().toString(36).substring(2, 12)}.jpg`;
      const filePath = `dishes/${fileName}`;

      const { data, error } = await supabase.storage
        .from("restaurant-images")
        .upload(filePath, imageToUpload, {
          cacheControl: "3600",
          upsert: true
        });

      if (!error && data) {
        const { data: { publicUrl } } = supabase.storage
          .from("restaurant-images")
          .getPublicUrl(filePath);

        return publicUrl;
      } else {
        console.warn("Supabase Storage error (bucket missing or private), falling back to Base64:", error);
      }
    } catch (err) {
      console.warn("Supabase Storage exception, falling back to Base64:", err);
    }
  }

  // Fallback: Convert compressed file to lightweight Base64 Data URL if Supabase Storage is not ready
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(imageToUpload);
  });
};

export const seedSupabaseIfEmpty = async () => {
  if (!isSupabaseConfigured) return;
  try {
    const { count, error } = await supabase
      .from("dishes")
      .select("*", { count: "exact", head: true });

    if (!error && count === 0) {
      console.log("Seeding Supabase database...");

      // 1. Seed dishes
      const dishesToInsert = INITIAL_DISHES.map(d => ({
        id: d.id,
        name: d.name,
        price: Number(d.price),
        category: d.category,
        description: d.description || "",
        image: d.image || "",
        tags: Array.isArray(d.tags) ? d.tags.join(",") : (d.tags || ""),
        options_title: d.optionsTitle || "",
        options_choices: d.optionsChoices || ""
      }));
      await supabase.from("dishes").insert(dishesToInsert);

      // 2. Seed promotions
      const promosToInsert = INITIAL_PROMOTIONS.map(p => ({
        id: p.id,
        text: p.text,
        image: p.image || ""
      }));
      await supabase.from("promotions").insert(promosToInsert);

      // 3. Seed restaurant info
      const infoToInsert = {
        id: "default",
        name: RESTAURANT_INFO.name,
        phone: RESTAURANT_INFO.phone,
        whatsapp_link: RESTAURANT_INFO.whatsappLink,
        address: RESTAURANT_INFO.address,
        email: RESTAURANT_INFO.email || "info@tierraqueridadubai.com",
        instagram: RESTAURANT_INFO.instagram,
        tiktok: RESTAURANT_INFO.tiktok,
        facebook: RESTAURANT_INFO.facebook
      };
      await supabase.from("restaurant_info").upsert(infoToInsert);
      console.log("Seeding complete!");
    }
  } catch (e) {
    console.error("Error during Supabase seeding:", e);
  }
};

let lastSyncTimestamp = 0;

export const syncFromSupabase = async (force = false) => {
  if (!isSupabaseConfigured) return false;
  const now = Date.now();
  // Evitar re-descargas innecesarias si ya se sincronizó en los últimos 3 minutos
  if (!force && now - lastSyncTimestamp < 180000) {
    return false;
  }
  lastSyncTimestamp = now;

  try {
    await seedSupabaseIfEmpty();

    // 1. Fetch Dishes
    const { data: dishes, error: dishesError } = await supabase
      .from("dishes")
      .select("*")
      .order("created_at", { ascending: true });

    if (!dishesError && dishes && dishes.length > 0) {
      const mappedDishes = dishes.map(d => {
        const slug = (d.id || "").toLowerCase().replace(/-/g, "_").replace(/ /g, "_");
        const defaultWebp = `/images/${slug}.webp`;
        let img = d.image || "";
        // If the database has an old space-separated path or empty image, prioritize the clean local WebP
        if (!img || img.endsWith(".PNG") || img.endsWith(".jpeg") || img.includes(" ")) {
          img = defaultWebp;
        }
        return {
          id: d.id,
          name: d.name,
          price: Number(d.price),
          category: d.category,
          description: d.description || "",
          image: img,
          tags: d.tags ? d.tags.split(",").map(t => t.trim()) : [],
          optionsTitle: d.options_title || "",
          optionsChoices: d.options_choices || ""
        };
      });
      write(DISHES_KEY, mappedDishes);
    }

    // 2. Fetch Promotions
    const { data: promotions, error: promosError } = await supabase
      .from("promotions")
      .select("*")
      .order("created_at", { ascending: true });

    if (!promosError && promotions) {
      write(PROMOTIONS_KEY, promotions);
    }

    // 3. Fetch Restaurant Info
    const { data: info, error: infoError } = await supabase
      .from("restaurant_info")
      .select("*")
      .eq("id", "default")
      .maybeSingle();

    if (!infoError && info) {
      const mappedInfo = {
        name: info.name,
        phone: info.phone,
        whatsappLink: info.whatsapp_link,
        address: info.address,
        email: info.email || "info@tierraqueridadubai.com",
        instagram: info.instagram,
        tiktok: info.tiktok,
        facebook: info.facebook,
        storyTitle: info.story_title || "",
        storyText: info.story_text || "",
        storyPoint1Title: info.story_point1_title || "",
        storyPoint1Desc: info.story_point1_desc || "",
        storyPoint2Title: info.story_point2_title || "",
        storyPoint2Desc: info.story_point2_desc || "",
        storyPoint3Title: info.story_point3_title || "",
        storyPoint3Desc: info.story_point3_desc || "",
        storyPoint4Title: info.story_point4_title || "",
        storyPoint4Desc: info.story_point4_desc || "",
        gridImage1: info.grid_image1 || "",
        gridImage2: info.grid_image2 || "",
        gridImage3: info.grid_image3 || "",
        gridImage4: info.grid_image4 || "",
        heroBadge: info.hero_badge || "",
        heroTitle: info.hero_title || "",
        heroSubtitle: info.hero_subtitle || "",
        schedule: info.schedule || "",
        allergenNotice: info.allergen_notice || "",
        deliveryFee: info.delivery_fee != null ? Number(info.delivery_fee) : 20
      };
      write(INFO_KEY, mappedInfo);
    }

    // NOTA DE OPTIMIZACIÓN: Los visitantes regulares NO descargan pedidos ni analíticas,
    // ahorrando más del 95% del consumo mensual de ancho de banda (egress).
    return true;
  } catch (e) {
    console.error("Error during Supabase synchronization:", e);
    return false;
  }
};

// Sincronización exclusiva para la pestaña de Pedidos del Admin
export const fetchOrdersFromSupabase = async () => {
  if (!isSupabaseConfigured) return getOrders();
  try {
    const { data: dbOrders, error: ordersError } = await supabase
      .from("orders")
      .select("id, customer_name, customer_phone, customer_address, payment_method, total, items, created_at")
      .neq("payment_method", "SPY_ANALYTICS")
      .order("created_at", { ascending: false })
      .limit(50);

    if (!ordersError && dbOrders) {
      const mappedOrders = dbOrders.map(o => ({
        id: o.id,
        customerName: o.customer_name,
        customerPhone: o.customer_phone,
        customerAddress: o.customer_address,
        paymentMethod: o.payment_method,
        total: Number(o.total),
        items: o.items || [],
        date: o.created_at
      }));
      write(ORDERS_KEY, mappedOrders);
      return mappedOrders;
    }
  } catch (e) {
    console.warn("Notice syncing admin orders:", e);
  }
  return getOrders();
};

// Dishes (CRUD)
export const getDishes = () => {
  initDB();
  return read(DISHES_KEY, []);
};

export const saveDish = async (dish) => {
  if (ADMIN_MUTATIONS_FROZEN) {
    console.warn("ADMIN_MUTATIONS_FROZEN: Guardado de platos deshabilitado temporalmente.");
    return dish;
  }
  const dishes = getDishes();
  if (dish.id) {
    const index = dishes.findIndex(d => d.id === dish.id);
    if (index !== -1) {
      dishes[index] = dish;
    }
  } else {
    dish.id = "custom-" + Date.now();
    dishes.push(dish);
  }
  write(DISHES_KEY, dishes);

  if (isSupabaseConfigured) {
    try {
      const dbDish = {
        id: dish.id,
        name: dish.name,
        price: Number(dish.price),
        category: dish.category,
        description: dish.description || "",
        image: dish.image || "",
        tags: Array.isArray(dish.tags) ? dish.tags.join(",") : (dish.tags || ""),
        options_title: dish.optionsTitle || "",
        options_choices: dish.optionsChoices || ""
      };
      const { error } = await supabase.from("dishes").upsert(dbDish);
      if (error) console.error("Error upserting dish to Supabase:", error);
    } catch (err) {
      console.error("Network error upserting dish to Supabase:", err);
    }
  }
  return dish;
};

export const deleteDish = async (id) => {
  if (ADMIN_MUTATIONS_FROZEN) {
    console.warn("ADMIN_MUTATIONS_FROZEN: Eliminación de platos deshabilitada temporalmente.");
    return;
  }
  const idStr = String(id);
  const dishes = getDishes();
  const filtered = dishes.filter(d => String(d.id) !== idStr);
  write(DISHES_KEY, filtered);

  if (isSupabaseConfigured) {
    try {
      const { error } = await supabase.from("dishes").delete().eq("id", idStr);
      if (error) console.error("Error deleting dish from Supabase:", error);
    } catch (err) {
      console.error("Network error deleting dish from Supabase:", err);
    }
  }
};

export const resetDishes = () => {
  if (ADMIN_MUTATIONS_FROZEN) {
    console.warn("ADMIN_MUTATIONS_FROZEN: Reset de platos deshabilitado temporalmente.");
    return;
  }
  write(DISHES_KEY, INITIAL_DISHES);
  if (isSupabaseConfigured) {
    supabase.from("dishes").delete().neq("id", "none").then(() => {
      seedSupabaseIfEmpty();
    });
  }
};

// Users (Auth)
export const getUsers = () => {
  initDB();
  return read(USERS_KEY, []);
};

export const registerUser = async (email, password, name, phone = "", address = "") => {
  const cleanEmail = email.toLowerCase().trim();
  const users = getUsers();
  const existsLocal = users.find(u => u.email.toLowerCase().trim() === cleanEmail);

  if (isSupabaseConfigured) {
    try {
      const { data: existingRemote } = await supabase
        .from("users")
        .select("email")
        .eq("email", cleanEmail)
        .maybeSingle();
      if (existingRemote) {
        throw new Error("El correo electrónico ya está registrado.");
      }
    } catch (e) {
      if (e.message && e.message.includes("ya está registrado")) throw e;
      console.warn("Notice checking remote user:", e);
    }
  } else if (existsLocal) {
    throw new Error("El correo electrónico ya está registrado.");
  }

  const newUser = {
    email: cleanEmail,
    password,
    name: name.trim(),
    role: "customer",
    phone: (phone || "").trim(),
    address: (address || "").trim()
  };

  const localIdx = users.findIndex(u => u.email.toLowerCase().trim() === cleanEmail);
  if (localIdx !== -1) users[localIdx] = newUser;
  else users.push(newUser);
  write(USERS_KEY, users);

  if (isSupabaseConfigured) {
    try {
      await supabase.from("users").upsert(newUser);
    } catch (e) {
      console.warn("Notice saving user to Supabase:", e);
    }
  }

  return newUser;
};

export const loginUser = async (email, password) => {
  const cleanEmail = email.toLowerCase().trim();
  const users = getUsers();

  // 1. Check local cache first (includes admin and previously synced users)
  let user = users.find(
    u => u.email.toLowerCase().trim() === cleanEmail && u.password === password
  );

  // 2. If not found locally, check Supabase cloud (cross-device / cross-browser login)
  if (!user && isSupabaseConfigured) {
    try {
      const { data: remoteUser, error } = await supabase
        .from("users")
        .select("*")
        .eq("email", cleanEmail)
        .maybeSingle();

      if (!error && remoteUser && remoteUser.password === password) {
        user = {
          email: remoteUser.email,
          password: remoteUser.password,
          name: remoteUser.name || "",
          role: remoteUser.role || "customer",
          phone: remoteUser.phone || "",
          address: remoteUser.address || ""
        };
        const idx = users.findIndex(u => u.email.toLowerCase().trim() === cleanEmail);
        if (idx !== -1) users[idx] = user;
        else users.push(user);
        write(USERS_KEY, users);
      }
    } catch (e) {
      console.warn("Notice fetching user from Supabase:", e);
    }
  }

  if (!user) {
    throw new Error("Usuario/correo o contraseña incorrectos.");
  }
  write(SESSION_KEY, user);
  return user;
};

export const logoutUser = () => {
  localStorage.removeItem(SESSION_KEY);
};

export const getCurrentSession = () => {
  return read(SESSION_KEY, null);
};

export const updateCurrentSessionAddress = (address, phone) => {
  const session = getCurrentSession();
  if (session) {
    session.address = address;
    session.phone = phone;
    write(SESSION_KEY, session);
    
    const users = getUsers();
    const index = users.findIndex(u => u.email === session.email);
    if (index !== -1) {
      users[index].address = address;
      users[index].phone = phone;
      write(USERS_KEY, users);
    }
  }
};

export const updateUserProfile = async ({ name, phone, address, email, password }) => {
  const session = getCurrentSession();
  if (!session) throw new Error("No hay una sesión activa.");

  const users = getUsers();
  const index = users.findIndex(
    u => u.email.toLowerCase().trim() === session.email.toLowerCase().trim()
  );

  if (index === -1) throw new Error("Usuario no encontrado en la base de datos.");

  // If changing email, check that it doesn't collide with another user
  if (email && email.toLowerCase().trim() !== session.email.toLowerCase().trim()) {
    const emailExists = users.some(
      (u, idx) => idx !== index && u.email.toLowerCase().trim() === email.toLowerCase().trim()
    );
    if (emailExists) throw new Error("El correo electrónico ya está registrado por otro usuario.");
    users[index].email = email.toLowerCase().trim();
  }

  if (name) users[index].name = name.trim();
  if (phone) users[index].phone = phone.trim();
  if (address) users[index].address = address.trim();
  if (password && password.trim()) users[index].password = password.trim();

  write(USERS_KEY, users);

  const updatedSession = { ...users[index] };
  write(SESSION_KEY, updatedSession);

  // Sync with loyalty card name if phone exists
  if (phone) {
    try {
      const card = await getLoyaltyCard(phone.trim());
      if (card) {
        card.customerName = name ? name.trim() : card.customerName;
        await upsertLoyaltyCard(card);
      }
    } catch (e) {
      console.warn("Could not sync loyalty card name:", e);
    }
  }

  return updatedSession;
};

// Orders
export const getOrders = () => {
  const allOrders = read(ORDERS_KEY, []);
  return allOrders.filter(
    (o) => o.paymentMethod !== "SPY_ANALYTICS" && !o.id?.startsWith("spy-")
  );
};

export const saveOrder = (order) => {
  const orders = getOrders();
  const newOrder = {
    ...order,
    id: "pedido-" + Math.floor(100000 + Math.random() * 900000),
    date: new Date().toISOString()
  };
  orders.push(newOrder);
  write(ORDERS_KEY, orders);

  if (isSupabaseConfigured) {
    const dbOrder = {
      id: newOrder.id,
      customer_name: newOrder.customerName || newOrder.name || "",
      customer_phone: newOrder.customerPhone || newOrder.phone || "",
      customer_address: newOrder.customerAddress || newOrder.address || "",
      payment_method: newOrder.paymentMethod || "cod",
      total: Number(newOrder.total),
      items: newOrder.items || []
    };
    supabase.from("orders").insert(dbOrder).then(({ error }) => {
      if (error) console.error("Error saving order to Supabase:", error);
    });
  }
  return newOrder;
};

// Promotions CRUD
export const getPromotions = () => {
  initDB();
  return read(PROMOTIONS_KEY, []);
};

export const savePromotion = async (promo) => {
  if (ADMIN_MUTATIONS_FROZEN) {
    console.warn("ADMIN_MUTATIONS_FROZEN: Guardado de promociones deshabilitado temporalmente.");
    return promo;
  }
  const promotions = getPromotions();
  const promoIdStr = promo.id ? String(promo.id) : ("promo-" + Date.now());
  const promoToSave = {
    ...promo,
    id: promoIdStr
  };

  const index = promotions.findIndex(p => String(p.id) === promoIdStr);
  if (index !== -1) {
    promotions[index] = promoToSave;
  } else {
    promotions.push(promoToSave);
  }
  write(PROMOTIONS_KEY, promotions);

  if (isSupabaseConfigured) {
    const dbPromo = {
      id: promoIdStr,
      text: promoToSave.text,
      image: promoToSave.image || ""
    };
    const { error } = await supabase.from("promotions").upsert(dbPromo);
    if (error) console.error("Error inserting promo to Supabase:", error);
  }
  return promoToSave;
};

export const deletePromotion = async (id) => {
  if (ADMIN_MUTATIONS_FROZEN) {
    console.warn("ADMIN_MUTATIONS_FROZEN: Eliminación de promociones deshabilitada temporalmente.");
    return;
  }
  const idStr = String(id);
  const promotions = getPromotions();
  const filtered = promotions.filter(p => String(p.id) !== idStr);
  write(PROMOTIONS_KEY, filtered);

  if (isSupabaseConfigured) {
    const { error } = await supabase.from("promotions").delete().eq("id", idStr);
    if (error) console.error("Error deleting promo from Supabase:", error);
  }
};

export const resetPromotions = () => {
  if (ADMIN_MUTATIONS_FROZEN) {
    console.warn("ADMIN_MUTATIONS_FROZEN: Reset de promociones deshabilitado temporalmente.");
    return;
  }
  write(PROMOTIONS_KEY, INITIAL_PROMOTIONS);
  if (isSupabaseConfigured) {
    supabase.from("promotions").delete().neq("id", "none").then(() => {
      seedSupabaseIfEmpty();
    });
  }
};

// Contact Info / Restaurant Info
export const getRestaurantInfo = () => {
  initDB();
  const info = read(INFO_KEY, RESTAURANT_INFO);
  if (!info.email) {
    info.email = "info@tierraqueridadubai.com";
    write(INFO_KEY, info);
  }
  return info;
};

export const saveRestaurantInfo = async (info) => {
  if (ADMIN_MUTATIONS_FROZEN) {
    console.warn("ADMIN_MUTATIONS_FROZEN: Guardado de información deshabilitado temporalmente.");
    return info;
  }
  if (info.phone) {
    const cleanPhone = info.phone.replace(/[^0-9]/g, "");
    info.whatsappLink = `https://wa.me/${cleanPhone}`;
  }
  write(INFO_KEY, info);

  if (isSupabaseConfigured) {
    const dbInfo = {
      id: "default",
      name: info.name,
      phone: info.phone,
      whatsapp_link: info.whatsappLink,
      address: info.address,
      email: info.email || "",
      instagram: info.instagram || "",
      tiktok: info.tiktok || "",
      facebook: info.facebook || "",
      story_title: info.storyTitle || "",
      story_text: info.storyText || "",
      story_point1_title: info.storyPoint1Title || "",
      story_point1_desc: info.storyPoint1Desc || "",
      story_point2_title: info.storyPoint2Title || "",
      story_point2_desc: info.storyPoint2Desc || "",
      story_point3_title: info.storyPoint3Title || "",
      story_point3_desc: info.storyPoint3Desc || "",
      story_point4_title: info.storyPoint4Title || "",
      story_point4_desc: info.storyPoint4Desc || "",
      grid_image1: info.gridImage1 || "",
      grid_image2: info.gridImage2 || "",
      grid_image3: info.gridImage3 || "",
      grid_image4: info.gridImage4 || "",
      hero_badge: info.heroBadge || "",
      hero_title: info.heroTitle || "",
      hero_subtitle: info.heroSubtitle || "",
      schedule: info.schedule || "",
      allergen_notice: info.allergenNotice || "",
      delivery_fee: Number(info.deliveryFee ?? 20)
    };
    const { error } = await supabase.from("restaurant_info").upsert(dbInfo);
    if (error) {
      console.warn("Supabase info update notice:", error.message);
    }
  }
  return info;
};

export const resetRestaurantInfo = () => {
  if (ADMIN_MUTATIONS_FROZEN) {
    console.warn("ADMIN_MUTATIONS_FROZEN: Reset de información deshabilitado temporalmente.");
    return RESTAURANT_INFO;
  }
  write(INFO_KEY, RESTAURANT_INFO);
  if (isSupabaseConfigured) {
    const dbInfo = {
      id: "default",
      name: RESTAURANT_INFO.name,
      phone: RESTAURANT_INFO.phone,
      whatsapp_link: RESTAURANT_INFO.whatsappLink,
      address: RESTAURANT_INFO.address,
      email: RESTAURANT_INFO.email || "info@tierraqueridadubai.com",
      instagram: RESTAURANT_INFO.instagram,
      tiktok: RESTAURANT_INFO.tiktok,
      facebook: RESTAURANT_INFO.facebook,
      story_title: RESTAURANT_INFO.storyTitle || "",
      story_text: RESTAURANT_INFO.storyText || "",
      story_point1_title: RESTAURANT_INFO.storyPoint1Title || "",
      story_point1_desc: RESTAURANT_INFO.storyPoint1Desc || "",
      story_point2_title: RESTAURANT_INFO.storyPoint2Title || "",
      story_point2_desc: RESTAURANT_INFO.storyPoint2Desc || "",
      story_point3_title: RESTAURANT_INFO.storyPoint3Title || "",
      story_point3_desc: RESTAURANT_INFO.storyPoint3Desc || "",
      story_point4_title: RESTAURANT_INFO.storyPoint4Title || "",
      story_point4_desc: RESTAURANT_INFO.storyPoint4Desc || "",
      grid_image1: RESTAURANT_INFO.gridImage1 || "",
      grid_image2: RESTAURANT_INFO.gridImage2 || "",
      grid_image3: RESTAURANT_INFO.gridImage3 || "",
      grid_image4: RESTAURANT_INFO.gridImage4 || ""
    };
    supabase.from("restaurant_info").upsert(dbInfo).then(({ error }) => {
      if (error) console.error("Error resetting info in Supabase:", error);
    });
  }
  return RESTAURANT_INFO;
};

// ─── Delivery Rates ──────────────────────────────────────────────
const defaultDeliveryConfig = {
  rates: DEFAULT_DELIVERY_RATES,
  maxKm: DEFAULT_MAX_DELIVERY_KM,
  freeDeliveryMin: DEFAULT_FREE_DELIVERY_MIN,
};

export const getDeliveryRates = () => {
  const data = localStorage.getItem(DELIVERY_RATES_KEY);
  if (data) {
    try { return JSON.parse(data); } catch { /* fall through */ }
  }
  return { ...defaultDeliveryConfig };
};

export const saveDeliveryRates = async (config) => {
  if (ADMIN_MUTATIONS_FROZEN) {
    console.warn("ADMIN_MUTATIONS_FROZEN: Guardado de tarifas deshabilitado temporalmente.");
    return config;
  }
  localStorage.setItem(DELIVERY_RATES_KEY, JSON.stringify(config));
  if (isSupabaseConfigured) {
    const dbPayload = {
      id: "default",
      delivery_rates: config.rates || DEFAULT_DELIVERY_RATES,
      max_delivery_km: Number(config.maxKm ?? DEFAULT_MAX_DELIVERY_KM),
      free_delivery_min: Number(config.freeDeliveryMin ?? DEFAULT_FREE_DELIVERY_MIN),
    };
    const { error } = await supabase.from("restaurant_info").upsert(dbPayload);
    if (error) console.warn("Supabase saveDeliveryRates notice:", error.message);
  }
  return config;
};

