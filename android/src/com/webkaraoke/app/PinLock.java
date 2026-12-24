package com.webkaraoke.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import java.security.MessageDigest;
import java.security.SecureRandom;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/**
 * PIN lock for opening the app. Only a salted PBKDF2 hash of the PIN is stored. After 5 wrong
 * tries the wait doubles (30 s, 60 s, …). A forgotten PIN can only be cleared by clearing the
 * app's data in Android settings. Changes are saved with commit(), not apply(): the PIN and the
 * wrong tries must be there even if the app is closed right after.
 */
final class PinLock {
    private static final String PREFS = "lock";
    private static final int ITERATIONS = 20000;

    /** Locked until the PIN is entered; locks again when the app goes to the background. */
    static volatile boolean locked = true;

    private PinLock() {
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean hasPin(Context c) {
        return !prefs(c).getString("hash", "").isEmpty();
    }

    static boolean isLocked(Context c) {
        return hasPin(c) && locked;
    }

    static boolean valid(String pin) {
        return pin != null && pin.matches("[0-9]{4,8}");
    }

    /** "ok", "wrong" or "wait:<seconds>". */
    static String unlock(Context c, String pin) {
        String r = check(c, pin);
        if ("ok".equals(r)) locked = false;
        return r;
    }

    /** Checks a PIN with the attempt limit. "ok", "wrong" or "wait:<seconds>". */
    static String check(Context c, String pin) {
        SharedPreferences p = prefs(c);
        long now = System.currentTimeMillis();
        long until = p.getLong("waitUntil", 0);
        if (now < until) return "wait:" + ((until - now + 999) / 1000);
        if (valid(pin) && MessageDigest.isEqual(hash(pin, p.getString("salt", "")), Base64.decode(p.getString("hash", ""), Base64.NO_WRAP))) {
            p.edit().putInt("fails", 0).putLong("waitUntil", 0).commit();
            return "ok";
        }
        int fails = p.getInt("fails", 0) + 1;
        SharedPreferences.Editor e = p.edit().putInt("fails", fails);
        if (fails >= 5) {
            long wait = 30000L << Math.min(fails - 5, 6); // 30 s … 32 min
            e.putLong("waitUntil", now + wait);
            e.commit();
            return "wait:" + (wait / 1000);
        }
        e.commit();
        return "wrong";
    }

    /** Sets a new PIN; needs the current one if there is one. "ok", "wrong", "wait:N" or "invalid". */
    static String setPin(Context c, String current, String next) {
        if (!valid(next)) return "invalid";
        if (hasPin(c)) {
            String r = check(c, current);
            if (!"ok".equals(r)) return r;
        }
        byte[] salt = new byte[16];
        new SecureRandom().nextBytes(salt);
        String s = Base64.encodeToString(salt, Base64.NO_WRAP);
        prefs(c).edit()
                .putString("salt", s)
                .putString("hash", Base64.encodeToString(hash(next, s), Base64.NO_WRAP))
                .putInt("fails", 0).putLong("waitUntil", 0)
                .commit();
        locked = false;
        return "ok";
    }

    /** Turns the lock off; needs the current PIN. */
    static String removePin(Context c, String current) {
        String r = check(c, current);
        if ("ok".equals(r)) prefs(c).edit().clear().commit();
        return r;
    }

    private static byte[] hash(String pin, String salt) {
        try {
            PBEKeySpec spec = new PBEKeySpec(pin.toCharArray(), Base64.decode(salt, Base64.NO_WRAP), ITERATIONS, 256);
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA1").generateSecret(spec).getEncoded();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
