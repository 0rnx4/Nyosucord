package app.nyosucord.manager.installer

import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.cert.Certificate
import java.security.spec.ECGenParameterSpec

interface Signer {
    fun isReady(): Boolean
    fun sign(data: ByteArray): ByteArray
    fun certificate(): Certificate?
}

class KeystoreSigner(private val alias: String = "nyosu_presign") : Signer {

    private fun loadKey(): PrivateKey? {
        val store = KeyStore.getInstance("AndroidKeyStore")
        store.load(null)
        val entry = store.getEntry(alias, null) as? KeyStore.PrivateKeyEntry ?: return null
        return entry.privateKey
    }

    private fun generateKey(): PrivateKey {
        val spec = android.security.keystore.KeyGenParameterSpec.Builder(
            alias,
            android.security.keystore.KeyProperties.PURPOSE_SIGN or
                android.security.keystore.KeyProperties.PURPOSE_VERIFY
        )
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(android.security.keystore.KeyProperties.DIGEST_SHA256)
            .build()
        val generator = KeyPairGenerator.getInstance(
            android.security.keystore.KeyProperties.KEY_ALGORITHM_EC,
            "AndroidKeyStore"
        )
        generator.initialize(spec)
        return generator.generateKeyPair().private
    }

    override fun isReady(): Boolean = try {
        loadKey() != null || generateKey() != null
    } catch (t: Throwable) {
        false
    }

    override fun sign(data: ByteArray): ByteArray {
        val key = loadKey() ?: generateKey()
        val signature = Signature.getInstance("SHA256withECDSA")
        signature.initSign(key)
        signature.update(data)
        return signature.sign()
    }

    override fun certificate(): Certificate? = try {
        val store = KeyStore.getInstance("AndroidKeyStore")
        store.load(null)
        store.getCertificate(alias)
    } catch (t: Throwable) {
        null
    }
}
