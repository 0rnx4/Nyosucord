package app.nyosucord.loader;

import android.app.Activity;
import android.app.AppComponentFactory;
import android.app.Application;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.ContentProvider;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;

/**
 * Injected into the patched Discord APK as appComponentFactory.
 *
 * Delegates component creation to the original factory (if any), then
 * loads the Nyosucord JS bundle into the React Native catalyst instance
 * as soon as it initializes. The original Application class is left
 * untouched, so getApplication() casts in host code keep working.
 */
public class NyosuComponentFactory extends AppComponentFactory {
    private static final String TAG = "NyosucordLoader";
    private AppComponentFactory delegate;
    private boolean delegateResolved;
    private static boolean injectionStarted;

    private AppComponentFactory delegate(ClassLoader cl, Context context) {
        if (delegateResolved) return delegate;
        delegateResolved = true;
        try {
            String original = readAssetText(context, "nyosucord/original-factory.txt");
            if (original == null) original = readOriginalFactoryFromApk();
            if (original != null && !original.trim().isEmpty()
                    && !original.trim().equals(getClass().getName())) {
                Class<?> clazz = Class.forName(original.trim(), true, cl);
                delegate = (AppComponentFactory) clazz.getDeclaredConstructor().newInstance();
                Log.i(TAG, "delegating to original factory " + original.trim());
            }
        } catch (Throwable t) {
            Log.w(TAG, "original factory unavailable, using default", t);
            delegate = null;
        }
        return delegate;
    }

    @Override
    public Application instantiateApplication(ClassLoader cl, String className)
            throws InstantiationException, IllegalAccessException, ClassNotFoundException {
        AppComponentFactory original = delegate(cl, null);
        Application app = original != null
                ? original.instantiateApplication(cl, className)
                : super.instantiateApplication(cl, className);
        startInjection(app);
        return app;
    }

    @Override
    public Activity instantiateActivity(ClassLoader cl, String className, Intent intent)
            throws InstantiationException, IllegalAccessException, ClassNotFoundException {
        AppComponentFactory original = delegate(cl, null);
        return original != null
                ? original.instantiateActivity(cl, className, intent)
                : super.instantiateActivity(cl, className, intent);
    }

    @Override
    public Service instantiateService(ClassLoader cl, String className, Intent intent)
            throws InstantiationException, IllegalAccessException, ClassNotFoundException {
        AppComponentFactory original = delegate(cl, null);
        return original != null
                ? original.instantiateService(cl, className, intent)
                : super.instantiateService(cl, className, intent);
    }

    @Override
    public BroadcastReceiver instantiateReceiver(ClassLoader cl, String className, Intent intent)
            throws InstantiationException, IllegalAccessException, ClassNotFoundException {
        AppComponentFactory original = delegate(cl, null);
        return original != null
                ? original.instantiateReceiver(cl, className, intent)
                : super.instantiateReceiver(cl, className, intent);
    }

    @Override
    public ContentProvider instantiateProvider(ClassLoader cl, String className)
            throws InstantiationException, IllegalAccessException, ClassNotFoundException {
        AppComponentFactory original = delegate(cl, null);
        return original != null
                ? original.instantiateProvider(cl, className)
                : super.instantiateProvider(cl, className);
    }

    @Override
    public ClassLoader instantiateClassLoader(ClassLoader cl, android.content.pm.ApplicationInfo aInfo) {
        AppComponentFactory original = delegate(cl, null);
        return original != null
                ? original.instantiateClassLoader(cl, aInfo)
                : super.instantiateClassLoader(cl, aInfo);
    }

    /**
     * At instantiateApplication time there is no Context yet, so read
     * the original factory name straight from our own APK file, located
     * through ActivityThread's bound ApplicationInfo.
     */
    private static String readOriginalFactoryFromApk() {
        try {
            Class<?> activityThread = Class.forName("android.app.ActivityThread");
            Object thread = activityThread.getMethod("currentActivityThread").invoke(null);
            java.lang.reflect.Field boundField = activityThread.getDeclaredField("mBoundApplication");
            boundField.setAccessible(true);
            Object bound = boundField.get(thread);
            java.lang.reflect.Field infoField = bound.getClass().getDeclaredField("appInfo");
            infoField.setAccessible(true);
            android.content.pm.ApplicationInfo info =
                    (android.content.pm.ApplicationInfo) infoField.get(bound);
            try (java.util.zip.ZipFile zip = new java.util.zip.ZipFile(info.sourceDir)) {
                java.util.zip.ZipEntry entry = zip.getEntry("assets/nyosucord/original-factory.txt");
                if (entry == null) return null;
                try (InputStream in = zip.getInputStream(entry)) {
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    byte[] buffer = new byte[1024];
                    int read;
                    while ((read = in.read(buffer)) >= 0) {
                        if (read > 0) out.write(buffer, 0, read);
                    }
                    return new String(out.toByteArray(), StandardCharsets.UTF_8);
                }
            }
        } catch (Throwable t) {
            return null;
        }
    }

    private static String readAssetText(Context context, String path) {
        AssetManager assets = null;
        try {
            if (context != null) assets = context.getAssets();
        } catch (Throwable ignored) {
        }
        if (assets == null) {
            // During instantiateApplication the Application has no base
            // context yet; read from our own APK via the class loader's
            // resource lookup is unreliable, so the caller retries with
            // a real context. The factory name is also embedded below.
            return null;
        }
        try (InputStream in = assets.open(path)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int read;
            while ((read = in.read(buffer)) >= 0) {
                if (read > 0) out.write(buffer, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (Throwable t) {
            return null;
        }
    }

    private void startInjection(final Application app) {
        synchronized (NyosuComponentFactory.class) {
            if (injectionStarted) return;
            injectionStarted = true;
        }
        Thread thread = new Thread(() -> {
            try {
                // Wait until the Application has a base context.
                Context context = null;
                for (int i = 0; i < 100 && context == null; i++) {
                    try {
                        context = app.getApplicationContext();
                    } catch (Throwable ignored) {
                    }
                    if (context == null) Thread.sleep(100);
                }
                if (context == null) {
                    Log.w(TAG, "application context never became available");
                    return;
                }
                // Resolve the original factory now that assets are readable;
                // component creation after this point delegates correctly.
                delegateResolved = false;
                delegate(app.getClassLoader(), context);

                File bundleFile = extractBundle(context);
                if (bundleFile == null) return;
                injectIntoReactNative(app, bundleFile);
            } catch (Throwable t) {
                Log.e(TAG, "injection failed", t);
            }
        }, "nyosucord-loader");
        thread.setDaemon(true);
        thread.start();
    }

    private File extractBundle(Context context) {
        try {
            File dir = new File(context.getFilesDir(), "nyosucord");
            if (!dir.exists() && !dir.mkdirs()) return null;
            File out = new File(dir, "bundle.js");
            try (InputStream in = context.getAssets().open("nyosucord/bundle.js");
                 FileOutputStream fileOut = new FileOutputStream(out)) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) >= 0) {
                    if (read > 0) fileOut.write(buffer, 0, read);
                }
            }
            Log.i(TAG, "bundle extracted: " + out.length() + " bytes");
            return out;
        } catch (Throwable t) {
            Log.e(TAG, "bundle extraction failed", t);
            return null;
        }
    }

    /**
     * Find the ReactInstanceManager through the Application's
     * getReactNativeHost() and load our bundle when the catalyst
     * instance initializes. All host classes are reached reflectively;
     * no host class names are compiled in.
     */
    private void injectIntoReactNative(Application app, File bundleFile) throws Exception {
        Object reactNativeHost = null;
        for (int i = 0; i < 600 && reactNativeHost == null; i++) {
            reactNativeHost = callNoArg(app, "getReactNativeHost");
            if (reactNativeHost == null) Thread.sleep(100);
        }
        if (reactNativeHost == null) {
            Log.w(TAG, "ReactNativeHost not found; bundle not loaded");
            return;
        }
        Object instanceManager = callNoArg(reactNativeHost, "getReactInstanceManager");
        if (instanceManager == null) {
            Log.w(TAG, "ReactInstanceManager not found; bundle not loaded");
            return;
        }

        final boolean[] loaded = {false};
        Runnable loadBundle = () -> {
            synchronized (loaded) {
                if (loaded[0]) return;
                loaded[0] = true;
            }
            try {
                Object catalyst = callNoArg(instanceManager, "getCurrentReactContext");
                if (catalyst == null) catalyst = callNoArg(instanceManager, "getCurrentCatalystInstance");
                if (catalyst == null) {
                    Log.w(TAG, "catalyst instance unavailable at load time");
                    return;
                }
                Method load = findMethod(catalyst.getClass(), "loadScriptFromFile",
                        String.class, String.class, boolean.class);
                if (load == null) {
                    Log.w(TAG, "loadScriptFromFile not found on " + catalyst.getClass().getName());
                    return;
                }
                load.setAccessible(true);
                load.invoke(catalyst, bundleFile.getAbsolutePath(),
                        bundleFile.getAbsolutePath(), false);
                Log.i(TAG, "Nyosucord bundle loaded into React Native");
            } catch (Throwable t) {
                Log.e(TAG, "bundle load failed", t);
            }
        };

        // If RN is already initialized, load immediately; otherwise wait
        // for the instance-initialized callback.
        Object existing = callNoArg(instanceManager, "getCurrentReactContext");
        if (existing != null) {
            loadBundle.run();
            return;
        }
        Class<?> listenerClass = null;
        for (Method method : instanceManager.getClass().getMethods()) {
            if (method.getName().equals("addReactInstanceEventListener")
                    && method.getParameterCount() == 1) {
                listenerClass = method.getParameterTypes()[0];
                break;
            }
        }
        if (listenerClass == null || !listenerClass.isInterface()) {
            // Fallback: poll for the catalyst instance.
            for (int i = 0; i < 600; i++) {
                if (callNoArg(instanceManager, "getCurrentReactContext") != null) {
                    loadBundle.run();
                    return;
                }
                Thread.sleep(100);
            }
            Log.w(TAG, "catalyst instance never appeared");
            return;
        }
        InvocationHandler handler = (proxy, method, args) -> {
            if (method.getName().contains("CatalystInstanceInitialized")
                    || method.getName().contains("ReactContextInitialized")) {
                loadBundle.run();
            }
            return null;
        };
        Object listener = Proxy.newProxyInstance(
                listenerClass.getClassLoader(), new Class<?>[]{listenerClass}, handler);
        Method add = findMethod(instanceManager.getClass(),
                "addReactInstanceEventListener", listenerClass);
        if (add != null) {
            add.setAccessible(true);
            add.invoke(instanceManager, listener);
            Log.i(TAG, "waiting for React Native initialization");
        }
    }

    private static Object callNoArg(Object target, String name) {
        try {
            Method method = findMethod(target.getClass(), name);
            if (method == null) return null;
            method.setAccessible(true);
            return method.invoke(target);
        } catch (InvocationTargetException e) {
            return null;
        } catch (Throwable t) {
            return null;
        }
    }

    private static Method findMethod(Class<?> clazz, String name, Class<?>... params) {
        Class<?> current = clazz;
        while (current != null) {
            try {
                return current.getDeclaredMethod(name, params);
            } catch (NoSuchMethodException ignored) {
                current = current.getSuperclass();
            }
        }
        return null;
    }
}
