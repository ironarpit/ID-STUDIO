package com.ironarpit.idstudio;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyInfo;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException;
import androidx.credentials.exceptions.GetCredentialUnsupportedException;
import androidx.credentials.exceptions.NoCredentialException;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

import java.lang.reflect.Method;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "IDStudioCentralControl")
public class IDStudioCentralControlPlugin extends Plugin {

    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String ECDSA_KEY_ALIAS = "idstudio_device_ecdsa_v1";
    private static final String AES_KEY_ALIAS = "idstudio_control_vault_aes_v1";
    private static final String PREFS_NAME = "idstudio_central_control_vault_v1";
    private static final String KEY_INSTALLATION_ID = "installation_id";
    private static final int GCM_IV_LENGTH = 12;
    private static final int GCM_TAG_BITS = 128;

    private final ExecutorService executor = Executors.newFixedThreadPool(2);
    private final Object keystoreLock = new Object();
    private volatile SecretKey cachedAesKey = null;
    private volatile KeyPair cachedDeviceKeyPair = null;
    private volatile String cachedInstallationId = null;
    private volatile Boolean cachedHardwareBacked = null;
    private final java.util.concurrent.ConcurrentHashMap<String, String> stateCache =
            new java.util.concurrent.ConcurrentHashMap<>();

    private SharedPreferences getVaultPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private SecretKey getOrCreateAesVaultKey() throws Exception {
        SecretKey existingKey = cachedAesKey;
        if (existingKey != null) {
            return existingKey;
        }
        synchronized (keystoreLock) {
            if (cachedAesKey != null) {
                return cachedAesKey;
            }
            KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(AES_KEY_ALIAS)) {
                KeyStore.SecretKeyEntry entry = (KeyStore.SecretKeyEntry) ks.getEntry(AES_KEY_ALIAS, null);
                if (entry != null) {
                    cachedAesKey = entry.getSecretKey();
                    return cachedAesKey;
                }
            }
            KeyGenerator keyGenerator = KeyGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_AES,
                    ANDROID_KEYSTORE
            );
            KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                    AES_KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build();
            keyGenerator.init(spec);
            cachedAesKey = keyGenerator.generateKey();
            return cachedAesKey;
        }
    }

    private String encryptString(String plaintext) throws Exception {
        SecretKey key = getOrCreateAesVaultKey();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] iv = cipher.getIV();
        byte[] encrypted = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        byte[] combined = new byte[iv.length + encrypted.length];
        System.arraycopy(iv, 0, combined, 0, iv.length);
        System.arraycopy(encrypted, 0, combined, iv.length, encrypted.length);
        return Base64.encodeToString(combined, Base64.NO_WRAP);
    }

    private String decryptString(String encoded) throws Exception {
        byte[] combined = Base64.decode(encoded, Base64.DEFAULT);
        if (combined.length <= GCM_IV_LENGTH) {
            return null;
        }
        byte[] iv = new byte[GCM_IV_LENGTH];
        byte[] ciphertext = new byte[combined.length - GCM_IV_LENGTH];
        System.arraycopy(combined, 0, iv, 0, GCM_IV_LENGTH);
        System.arraycopy(combined, GCM_IV_LENGTH, ciphertext, 0, ciphertext.length);

        SecretKey key = getOrCreateAesVaultKey();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        byte[] decrypted = cipher.doFinal(ciphertext);
        return new String(decrypted, StandardCharsets.UTF_8);
    }

    private KeyPair getOrCreateDeviceKeyPair() throws Exception {
        KeyPair existingPair = cachedDeviceKeyPair;
        if (existingPair != null) {
            return existingPair;
        }
        synchronized (keystoreLock) {
            if (cachedDeviceKeyPair != null) {
                return cachedDeviceKeyPair;
            }
            KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(ECDSA_KEY_ALIAS)) {
                PrivateKey priv = (PrivateKey) ks.getKey(ECDSA_KEY_ALIAS, null);
                PublicKey pub = ks.getCertificate(ECDSA_KEY_ALIAS).getPublicKey();
                if (priv != null && pub != null) {
                    cachedDeviceKeyPair = new KeyPair(pub, priv);
                    return cachedDeviceKeyPair;
                }
            }

            KeyPairGenerator kpg = KeyPairGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_EC,
                    ANDROID_KEYSTORE
            );
            KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                    ECDSA_KEY_ALIAS,
                    KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY
            )
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .build();
            kpg.initialize(spec);
            cachedDeviceKeyPair = kpg.generateKeyPair();
            return cachedDeviceKeyPair;
        }
    }

    private boolean isKeyInsideSecureHardware(PrivateKey privateKey) {
        Boolean cached = cachedHardwareBacked;
        if (cached != null) {
            return cached;
        }
        try {
            KeyFactory factory = KeyFactory.getInstance(privateKey.getAlgorithm(), ANDROID_KEYSTORE);
            KeyInfo info = factory.getKeySpec(privateKey, KeyInfo.class);
            boolean hw;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                int secLevel = info.getSecurityLevel();
                hw = secLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT
                        || secLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX;
            } else {
                hw = info.isInsideSecureHardware();
            }
            cachedHardwareBacked = hw;
            return hw;
        } catch (Exception ignored) {
            cachedHardwareBacked = false;
            return false;
        }
    }

    private static byte[] toFixedUnsigned32Bytes(BigInteger coordinate) {
        byte[] raw = coordinate.toByteArray();
        byte[] fixed = new byte[32];
        if (raw.length == 32) {
            return raw;
        }
        if (raw.length > 32) {
            System.arraycopy(raw, raw.length - 32, fixed, 0, 32);
        } else {
            System.arraycopy(raw, 0, fixed, 32 - raw.length, raw.length);
        }
        return fixed;
    }

    private String getOrCreateInstallationId() throws Exception {
        String existingCached = cachedInstallationId;
        if (existingCached != null) {
            return existingCached;
        }
        synchronized (keystoreLock) {
            if (cachedInstallationId != null) {
                return cachedInstallationId;
            }
            SharedPreferences prefs = getVaultPrefs();
            String encExisting = prefs.getString(KEY_INSTALLATION_ID, null);
            if (encExisting != null) {
                try {
                    String existing = decryptString(encExisting);
                    if (existing != null && existing.length() >= 16) {
                        cachedInstallationId = existing;
                        return existing;
                    }
                } catch (Exception ignored) {
                    // Regenerate safely if vault ciphertext corrupted cleanly
                }
            }
            String freshId = "android-" + UUID.randomUUID().toString();
            prefs.edit().putString(KEY_INSTALLATION_ID, encryptString(freshId)).apply();
            cachedInstallationId = freshId;
            return freshId;
        }
    }

    private String resolveAppVersion() {
        try {
            PackageInfo info = getContext().getPackageManager()
                    .getPackageInfo(getContext().getPackageName(), 0);
            return info.versionName != null ? info.versionName : "1.0.0";
        } catch (Exception e) {
            return "1.0.0";
        }
    }

    @PluginMethod
    public void getDeviceIdentity(PluginCall call) {
        executor.execute(() -> {
            try {
                String installationId = getOrCreateInstallationId();
                KeyPair kp = getOrCreateDeviceKeyPair();
                ECPublicKey ecPub = (ECPublicKey) kp.getPublic();
                byte[] xBytes = toFixedUnsigned32Bytes(ecPub.getW().getAffineX());
                byte[] yBytes = toFixedUnsigned32Bytes(ecPub.getW().getAffineY());

                JSObject jwk = new JSObject();
                jwk.put("kty", "EC");
                jwk.put("crv", "P-256");
                jwk.put("x", Base64.encodeToString(xBytes, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP));
                jwk.put("y", Base64.encodeToString(yBytes, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP));

                String manufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
                String model = Build.MODEL != null ? Build.MODEL.trim() : "Android Device";
                String deviceLabel = (manufacturer.isEmpty() || model.toLowerCase().startsWith(manufacturer.toLowerCase()))
                        ? model
                        : manufacturer + " " + model;

                JSObject result = new JSObject();
                result.put("installationId", installationId);
                result.put("platform", "android");
                result.put("deviceLabel", deviceLabel);
                result.put("osVersion", "Android " + Build.VERSION.RELEASE + " (SDK " + Build.VERSION.SDK_INT + ")");
                result.put("appVersion", resolveAppVersion());
                result.put("publicKeyJwk", jwk);
                result.put("hardwareBacked", isKeyInsideSecureHardware(kp.getPrivate()));
                call.resolve(result);
            } catch (Exception ex) {
                call.reject("Failed to initialize Android Keystore identity: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void signChallenge(PluginCall call) {
        String payload = call.getString("payload");
        if (payload == null || payload.isEmpty()) {
            call.reject("Challenge payload is required.");
            return;
        }
        executor.execute(() -> {
            try {
                KeyPair kp = getOrCreateDeviceKeyPair();
                Signature sig = Signature.getInstance("SHA256withECDSA");
                sig.initSign(kp.getPrivate());
                sig.update(payload.getBytes(StandardCharsets.UTF_8));
                byte[] derSig = sig.sign();
                String encoded = Base64.encodeToString(
                        derSig,
                        Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP
                );
                JSObject result = new JSObject();
                result.put("signature", encoded);
                call.resolve(result);
            } catch (Exception ex) {
                call.reject("Failed to sign challenge using Android Keystore: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void saveEncryptedState(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.trim().isEmpty() || value == null) {
            call.reject("Both key and value are required.");
            return;
        }
        final String cleanKey = key.trim();
        executor.execute(() -> {
            try {
                String enc = encryptString(value);
                getVaultPrefs().edit().putString("state_" + cleanKey, enc).apply();
                stateCache.put(cleanKey, value);
                JSObject result = new JSObject();
                result.put("ok", true);
                call.resolve(result);
            } catch (Exception ex) {
                call.reject("Failed to save encrypted state: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void loadEncryptedState(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.trim().isEmpty()) {
            call.reject("key is required.");
            return;
        }
        final String cleanKey = key.trim();
        String cachedVal = stateCache.get(cleanKey);
        if (cachedVal != null) {
            JSObject result = new JSObject();
            result.put("value", cachedVal);
            call.resolve(result);
            return;
        }
        executor.execute(() -> {
            try {
                String enc = getVaultPrefs().getString("state_" + cleanKey, null);
                String decoded = enc != null ? decryptString(enc) : null;
                if (decoded != null) {
                    stateCache.put(cleanKey, decoded);
                }
                JSObject result = new JSObject();
                result.put("value", decoded);
                call.resolve(result);
            } catch (Exception ex) {
                JSObject result = new JSObject();
                result.put("value", null);
                call.resolve(result);
            }
        });
    }

    @PluginMethod
    public void clearEncryptedState(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.trim().isEmpty()) {
            call.reject("key is required.");
            return;
        }
        final String cleanKey = key.trim();
        stateCache.remove(cleanKey);
        executor.execute(() -> {
            getVaultPrefs().edit().remove("state_" + cleanKey).apply();
            JSObject result = new JSObject();
            result.put("ok", true);
            call.resolve(result);
        });
    }

    private static String sanitizeClientId(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim();
        while (cleaned.length() >= 2 && ((cleaned.startsWith("\"") && cleaned.endsWith("\"")) || (cleaned.startsWith("'") && cleaned.endsWith("'")))) {
            cleaned = cleaned.substring(1, cleaned.length() - 1).trim();
        }
        return cleaned;
    }

    private String checkGooglePlayServicesError(Context context) {
        try {
            Class<?> apiAvailClass = Class.forName("com.google.android.gms.common.GoogleApiAvailability");
            Method getInstance = apiAvailClass.getMethod("getInstance");
            Object instance = getInstance.invoke(null);
            Method isAvailable = apiAvailClass.getMethod("isGooglePlayServicesAvailable", Context.class);
            Object codeObj = isAvailable.invoke(instance, context);
            int code = (codeObj instanceof Integer) ? (Integer) codeObj : 0;
            if (code != 0) {
                Method getErrStr = apiAvailClass.getMethod("getErrorString", int.class);
                Object errStr = getErrStr.invoke(instance, code);
                return "Google Play Services is unavailable or outdated on this device (" + errStr + ", code " + code + ").";
            }
        } catch (Throwable ignored) {
            // If GoogleApiAvailability class isn't directly resolvable, CredentialManager itself validates providers
        }
        return null;
    }

    @PluginMethod
    public void signInWithGoogle(PluginCall call) {
        String serverClientId = sanitizeClientId(call.getString("serverClientId"));
        if (serverClientId.isEmpty() || !serverClientId.endsWith(".apps.googleusercontent.com")) {
            call.reject("Android Google OAuth Web Client ID is missing or malformed in this build.", "INVALID_CLIENT_ID");
            return;
        }
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            call.reject("Android Activity is unavailable for Google Sign-In.", "ACTIVITY_UNAVAILABLE");
            return;
        }
        String gmsError = checkGooglePlayServicesError(activity);
        if (gmsError != null) {
            call.reject(gmsError, "PLAY_SERVICES_UNAVAILABLE");
            return;
        }
        AtomicBoolean settled = new AtomicBoolean(false);
        activity.runOnUiThread(() -> runGoogleCredentialRequest(call, activity, serverClientId, true, false, settled));
    }

    private void settleReject(PluginCall call, AtomicBoolean settled, String message, String code, Throwable err) {
        if (!settled.compareAndSet(false, true)) {
            return;
        }
        if (err instanceof Exception) {
            call.reject(message, code, (Exception) err);
        } else {
            call.reject(message, code);
        }
    }

    private void runGoogleCredentialRequest(
            PluginCall call,
            Activity activity,
            String serverClientId,
            boolean useSignInButtonOption,
            boolean usedFallbackOneTap,
            AtomicBoolean settled
    ) {
        if (settled.get()) {
            return;
        }
        if (activity.isFinishing() || activity.isDestroyed()) {
            settleReject(call, settled, "Android Activity closed before Google Sign-In completed.", "ACTIVITY_UNAVAILABLE", null);
            return;
        }

        try {
            CredentialManager credentialManager = CredentialManager.create(activity);
            GetCredentialRequest.Builder reqBuilder = new GetCredentialRequest.Builder();

            if (useSignInButtonOption) {
                GetSignInWithGoogleOption signInOption = new GetSignInWithGoogleOption.Builder(serverClientId)
                        .build();
                reqBuilder.addCredentialOption(signInOption);
            } else {
                GetGoogleIdOption googleIdOption = new GetGoogleIdOption.Builder()
                        .setFilterByAuthorizedAccounts(false)
                        .setServerClientId(serverClientId)
                        .setAutoSelectEnabled(false)
                        .build();
                reqBuilder.addCredentialOption(googleIdOption);
            }

            Executor mainExecutor = ContextCompat.getMainExecutor(activity);
            credentialManager.getCredentialAsync(
                    activity,
                    reqBuilder.build(),
                    null,
                    mainExecutor,
                    new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                        @Override
                        public void onResult(@NonNull GetCredentialResponse response) {
                            Credential credential = response.getCredential();
                            if (credential instanceof CustomCredential
                                    && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                                try {
                                    GoogleIdTokenCredential googleCred =
                                            GoogleIdTokenCredential.createFrom(credential.getData());
                                    String idToken = googleCred.getIdToken();
                                    if (idToken == null || idToken.trim().isEmpty()) {
                                        settleReject(call, settled, "Google Sign-In returned an empty ID token.", "EMPTY_ID_TOKEN", null);
                                        return;
                                    }
                                    String email = googleCred.getId() != null ? googleCred.getId() : "";
                                    String displayName = googleCred.getDisplayName() != null && !googleCred.getDisplayName().trim().isEmpty()
                                            ? googleCred.getDisplayName().trim()
                                            : email;
                                    JSObject res = new JSObject();
                                    res.put("idToken", idToken);
                                    res.put("email", email);
                                    res.put("displayName", displayName);
                                    if (googleCred.getProfilePictureUri() != null) {
                                        res.put("picture", googleCred.getProfilePictureUri().toString());
                                    }
                                    if (settled.compareAndSet(false, true)) {
                                        call.resolve(res);
                                    }
                                } catch (Exception parseEx) {
                                    settleReject(
                                            call,
                                            settled,
                                            "Invalid Google ID token credential: " + parseEx.getMessage(),
                                            "TOKEN_PARSE_ERROR",
                                            parseEx
                                    );
                                }
                            } else {
                                settleReject(
                                        call,
                                        settled,
                                        "Unexpected credential type returned by Android Credential Manager: " + credential.getType(),
                                        "UNEXPECTED_CREDENTIAL",
                                        null
                                );
                            }
                        }

                        @Override
                        public void onError(@NonNull GetCredentialException err) {
                            if (err instanceof GetCredentialCancellationException) {
                                settleReject(call, settled, "Google Sign-In was cancelled.", "SIGN_IN_CANCELLED", err);
                                return;
                            }
                            if ((err instanceof NoCredentialException || err instanceof GetCredentialUnsupportedException)
                                    && useSignInButtonOption
                                    && !usedFallbackOneTap) {
                                activity.runOnUiThread(() ->
                                        runGoogleCredentialRequest(call, activity, serverClientId, false, true, settled)
                                );
                                return;
                            }

                            String rawMsg = err.getMessage() != null ? err.getMessage().trim() : "";
                            String errType = err.getType() != null ? err.getType() : err.getClass().getSimpleName();
                            if (rawMsg.contains("28444") || rawMsg.contains("DEVELOPER_ERROR")) {
                                settleReject(
                                        call,
                                        settled,
                                        "Google OAuth setup mismatch [28444]: Verify Android OAuth Client in Google Cloud uses package com.ironarpit.idstudio and the release keystore SHA-1 in the same project as the Web Client ID. (" + rawMsg + ")",
                                        "DEVELOPER_ERROR",
                                        err
                                );
                                return;
                            }
                            if (err instanceof NoCredentialException) {
                                settleReject(
                                        call,
                                        settled,
                                        "No Google account is available on this device or Android OAuth client verification failed. Check Google account sign-in in Android Settings and package/SHA-1 setup. (" + (rawMsg.isEmpty() ? errType : rawMsg) + ")",
                                        "NO_CREDENTIAL",
                                        err
                                );
                                return;
                            }
                            if (err instanceof GetCredentialProviderConfigurationException || err instanceof GetCredentialUnsupportedException) {
                                settleReject(
                                        call,
                                        settled,
                                        "Android Credential Manager / Google Play Services provider unavailable (" + errType + (rawMsg.isEmpty() ? "" : ": " + rawMsg) + "). Update Google Play Services and try again.",
                                        "PROVIDER_UNAVAILABLE",
                                        err
                                );
                                return;
                            }

                            String detail = rawMsg.isEmpty() ? errType : (errType + ": " + rawMsg);
                            settleReject(call, settled, "Google Sign-In failed (" + detail + ").", "GOOGLE_SIGN_IN_FAILED", err);
                        }
                    }
            );
        } catch (Throwable unexpected) {
            String msg = unexpected.getMessage() != null ? unexpected.getMessage() : unexpected.getClass().getSimpleName();
            settleReject(
                    call,
                    settled,
                    "Android Google Sign-In threw an unexpected error: " + msg,
                    "NATIVE_SIGNIN_EXCEPTION",
                    unexpected
            );
        }
    }
}
