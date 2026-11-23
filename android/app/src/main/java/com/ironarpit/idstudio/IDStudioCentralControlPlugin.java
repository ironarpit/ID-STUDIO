package com.ironarpit.idstudio;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyInfo;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.NoCredentialException;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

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
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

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

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private SharedPreferences getVaultPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private SecretKey getOrCreateAesVaultKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(AES_KEY_ALIAS)) {
            KeyStore.SecretKeyEntry entry = (KeyStore.SecretKeyEntry) ks.getEntry(AES_KEY_ALIAS, null);
            if (entry != null) {
                return entry.getSecretKey();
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
        return keyGenerator.generateKey();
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
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(ECDSA_KEY_ALIAS)) {
            PrivateKey priv = (PrivateKey) ks.getKey(ECDSA_KEY_ALIAS, null);
            PublicKey pub = ks.getCertificate(ECDSA_KEY_ALIAS).getPublicKey();
            if (priv != null && pub != null) {
                return new KeyPair(pub, priv);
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
        return kpg.generateKeyPair();
    }

    private boolean isKeyInsideSecureHardware(PrivateKey privateKey) {
        try {
            KeyFactory factory = KeyFactory.getInstance(privateKey.getAlgorithm(), ANDROID_KEYSTORE);
            KeyInfo info = factory.getKeySpec(privateKey, KeyInfo.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                int secLevel = info.getSecurityLevel();
                return secLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT
                        || secLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX;
            }
            return info.isInsideSecureHardware();
        } catch (Exception ignored) {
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

    private synchronized String getOrCreateInstallationId() throws Exception {
        SharedPreferences prefs = getVaultPrefs();
        String encExisting = prefs.getString(KEY_INSTALLATION_ID, null);
        if (encExisting != null) {
            try {
                String existing = decryptString(encExisting);
                if (existing != null && existing.length() >= 16) {
                    return existing;
                }
            } catch (Exception ignored) {
                // Regenerate safely if vault ciphertext corrupted cleanly
            }
        }
        String freshId = "android-" + UUID.randomUUID().toString();
        prefs.edit().putString(KEY_INSTALLATION_ID, encryptString(freshId)).apply();
        return freshId;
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
        executor.execute(() -> {
            try {
                String enc = encryptString(value);
                getVaultPrefs().edit().putString("state_" + key.trim(), enc).apply();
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
        executor.execute(() -> {
            try {
                String enc = getVaultPrefs().getString("state_" + key.trim(), null);
                JSObject result = new JSObject();
                result.put("value", enc != null ? decryptString(enc) : null);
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
        executor.execute(() -> {
            getVaultPrefs().edit().remove("state_" + key.trim()).apply();
            JSObject result = new JSObject();
            result.put("ok", true);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void signInWithGoogle(PluginCall call) {
        String serverClientId = call.getString("serverClientId");
        if (serverClientId == null || serverClientId.trim().isEmpty()) {
            call.reject("Google OAuth serverClientId is required for Android Credential Manager sign-in.");
            return;
        }
        boolean filterAuthorized = Boolean.TRUE.equals(call.getBoolean("filterByAuthorizedAccounts", false));
        runGoogleCredentialRequest(call, serverClientId.trim(), filterAuthorized, !filterAuthorized);
    }

    private void runGoogleCredentialRequest(
            PluginCall call,
            String serverClientId,
            boolean filterAuthorized,
            boolean alreadyRetriedAllAccounts
    ) {
        if (getActivity() == null) {
            call.reject("Android Activity unavailable for Google Sign-In.");
            return;
        }
        CredentialManager credentialManager = CredentialManager.create(getActivity());
        GetGoogleIdOption googleIdOption = new GetGoogleIdOption.Builder()
                .setFilterByAuthorizedAccounts(filterAuthorized)
                .setServerClientId(serverClientId)
                .setAutoSelectEnabled(false)
                .build();

        GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(googleIdOption)
                .build();

        credentialManager.getCredentialAsync(
                getActivity(),
                request,
                null,
                executor,
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(@NonNull GetCredentialResponse response) {
                        Credential credential = response.getCredential();
                        if (credential instanceof CustomCredential
                                && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                            try {
                                GoogleIdTokenCredential googleCred =
                                        GoogleIdTokenCredential.createFrom(credential.getData());
                                JSObject res = new JSObject();
                                res.put("idToken", googleCred.getIdToken());
                                res.put("email", googleCred.getId());
                                res.put("displayName", googleCred.getDisplayName());
                                if (googleCred.getProfilePictureUri() != null) {
                                    res.put("picture", googleCred.getProfilePictureUri().toString());
                                }
                                call.resolve(res);
                            } catch (Exception parseEx) {
                                call.reject("Invalid Google ID token credential: " + parseEx.getMessage(), parseEx);
                            }
                        } else {
                            call.reject("Unexpected credential type returned by Android Credential Manager.");
                        }
                    }

                    @Override
                    public void onError(@NonNull GetCredentialException err) {
                        if (err instanceof NoCredentialException && filterAuthorized && !alreadyRetriedAllAccounts) {
                            runGoogleCredentialRequest(call, serverClientId, false, true);
                            return;
                        }
                        if (err instanceof GetCredentialCancellationException) {
                            call.reject("Google Sign-In was cancelled.", "SIGN_IN_CANCELLED");
                            return;
                        }
                        call.reject("Google Sign-In failed: " + err.getMessage(), err);
                    }
                }
        );
    }
}
