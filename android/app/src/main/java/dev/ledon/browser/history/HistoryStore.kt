package dev.ledon.browser.history

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import android.database.sqlite.SQLiteOpenHelper
import android.util.Log
import java.util.concurrent.Executors

/** Browsing history in SQLite: one row per visit, newest first. */
class HistoryStore(context: Context) : SQLiteOpenHelper(context, DB_NAME, null, DB_VERSION) {

    data class Visit(val id: Long, val url: String, val title: String, val visitedAt: Long)

    /** Serial writer so a title update never overtakes the visit it belongs to. */
    private val writer = Executors.newSingleThreadExecutor()

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE visits (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL, " +
                "title TEXT NOT NULL DEFAULT '', visited_at INTEGER NOT NULL)",
        )
        db.execSQL("CREATE INDEX idx_visits_visited_at ON visits(visited_at)")
        db.execSQL("CREATE INDEX idx_visits_url ON visits(url)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Version 1 is the only schema so far.
    }

    /** Records a visit; an immediate repeat of the newest URL only refreshes that row. */
    fun record(url: String, title: String, now: Long = System.currentTimeMillis()): Long {
        val db = writableDatabase
        db.rawQuery("SELECT id, url FROM visits ORDER BY visited_at DESC, id DESC LIMIT 1", null).use { c ->
            if (c.moveToFirst() && c.getString(1) == url) {
                val id = c.getLong(0)
                val values = ContentValues().apply {
                    put("visited_at", now)
                    if (title.isNotEmpty()) put("title", title)
                }
                db.update("visits", values, "id = ?", arrayOf(id.toString()))
                return id
            }
        }
        val values = ContentValues().apply {
            put("url", url)
            put("title", title)
            put("visited_at", now)
        }
        return db.insert("visits", null, values)
    }

    /** Sets the title of the newest visit of [url]. */
    fun updateTitle(url: String, title: String) {
        writableDatabase.execSQL(
            "UPDATE visits SET title = ? WHERE id = " +
                "(SELECT id FROM visits WHERE url = ? ORDER BY visited_at DESC, id DESC LIMIT 1)",
            arrayOf(title, url),
        )
    }

    /** Visits whose URL or title contains [query] (all visits when blank), newest first. */
    fun search(query: String, limit: Int): List<Visit> {
        val q = query.trim()
        return if (q.isEmpty()) {
            read("SELECT id, url, title, visited_at FROM visits ORDER BY visited_at DESC, id DESC LIMIT ?", arrayOf(limit.toString()))
        } else {
            val like = "%" + escapeLike(q) + "%"
            read(
                "SELECT id, url, title, visited_at FROM visits WHERE url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' " +
                    "ORDER BY visited_at DESC, id DESC LIMIT ?",
                arrayOf(like, like, limit.toString()),
            )
        }
    }

    /** Distinct URLs matching [query] for address-bar suggestions, most recently visited first. */
    fun suggestions(query: String, limit: Int): List<Visit> {
        val like = "%" + escapeLike(query.trim()) + "%"
        return read(
            "SELECT MAX(id), url, title, MAX(visited_at) AS last FROM visits " +
                "WHERE url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' GROUP BY url ORDER BY last DESC LIMIT ?",
            arrayOf(like, like, limit.toString()),
        )
    }

    fun delete(id: Long) {
        writableDatabase.delete("visits", "id = ?", arrayOf(id.toString()))
    }

    fun clear() {
        writableDatabase.delete("visits", null, null)
    }

    fun recordAsync(url: String, title: String) = write { record(url, title) }

    fun updateTitleAsync(url: String, title: String) = write { updateTitle(url, title) }

    private fun write(block: () -> Unit) {
        writer.execute {
            try {
                block()
            } catch (e: SQLiteException) {
                Log.w(TAG, "History write failed: ${e.javaClass.simpleName}")
            }
        }
    }

    private fun read(sql: String, args: Array<String>): List<Visit> =
        readableDatabase.rawQuery(sql, args).use { c ->
            buildList {
                while (c.moveToNext()) add(Visit(c.getLong(0), c.getString(1), c.getString(2), c.getLong(3)))
            }
        }

    private fun escapeLike(text: String): String =
        text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")

    companion object {
        private const val TAG = "LedonHistory"
        private const val DB_NAME = "history.db"
        private const val DB_VERSION = 1

        /** Only real web pages are recorded: not the start page, about:blank or data: URLs. */
        fun isRecordable(url: String?): Boolean =
            url != null && (url.startsWith("http://", ignoreCase = true) || url.startsWith("https://", ignoreCase = true))
    }
}
