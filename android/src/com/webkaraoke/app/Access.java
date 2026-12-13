package com.webkaraoke.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import java.security.MessageDigest;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/**
 * Access password: a fresh install does nothing (no server, no screens) until the owner's
 * password is entered once. Set it on the PC with "npm run access-password".
 * After 5 wrong tries the wait doubles (30 s, 60 s, …).
 */
final class Access {
    private static final String PREFS = "access";

    private Access() {
    }

    static boolean required() {
        return !AccessKey.HASH.isEmpty();
    }

    static boolean isActivated(Context c) {
        return !required() || c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("activated", false);
    }

    /** "ok", "wrong" or "wait:<seconds>". */
    static String activate(Context c, String password) {
        if (!required()) return "ok";
        SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long now = System.currentTimeMillis();
        long until = p.getLong("waitUntil", 0);
        if (now < until) return "wait:" + ((until - now + 999) / 1000);
        if (password != null && !password.isEmpty() && MessageDigest.isEqual(hash(password), Base64.decode(AccessKey.HASH, Base64.NO_WRAP))) {
            p.edit().putBoolean("activated", true).putInt("fails", 0).putLong("waitUntil", 0).apply();
            return "ok";
        }
        int fails = p.getInt("fails", 0) + 1;
        SharedPreferences.Editor e = p.edit().putInt("fails", fails);
        if (fails >= 5) {
            long wait = 30000L << Math.min(fails - 5, 6);
            e.putLong("waitUntil", now + wait).apply();
            return "wait:" + (wait / 1000);
        }
        e.apply();
        return "wrong";
    }

    private static byte[] hash(String password) {
        try {
            PBEKeySpec spec = new PBEKeySpec(password.toCharArray(), Base64.decode(AccessKey.SALT, Base64.NO_WRAP), AccessKey.ITERATIONS, 256);
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
