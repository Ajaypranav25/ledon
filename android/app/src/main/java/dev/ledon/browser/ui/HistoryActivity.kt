package dev.ledon.browser.ui

import android.database.sqlite.SQLiteException
import android.os.Bundle
import android.text.format.DateUtils
import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.isVisible
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import dev.ledon.browser.R
import dev.ledon.browser.databinding.ActivityHistoryBinding
import dev.ledon.browser.databinding.ItemHistoryBinding
import dev.ledon.browser.history.HistoryStore
import dev.ledon.browser.ledon
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Browsing history, newest first, with search, delete and clear all. */
class HistoryActivity : AppCompatActivity() {
    private lateinit var binding: ActivityHistoryBinding
    private val adapter = HistoryAdapter(onOpen = ::open, onDelete = ::delete)
    private var loadJob: Job? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        binding = ActivityHistoryBinding.inflate(layoutInflater)
        setContentView(binding.root)
        binding.root.padForSystemBars()
        binding.toolbar.setNavigationOnClickListener { finish() }
        binding.toolbar.inflateMenu(R.menu.history_menu)
        binding.toolbar.setOnMenuItemClickListener { item ->
            if (item.itemId == R.id.action_clear_history) {
                confirmClear()
                true
            } else {
                false
            }
        }
        binding.list.layoutManager = LinearLayoutManager(this)
        binding.list.adapter = adapter
        binding.search.doAfterTextChanged { reload() }
        reload()
    }

    private fun reload() {
        val query = binding.search.text?.toString().orEmpty()
        loadJob?.cancel()
        loadJob = lifecycleScope.launch {
            val visits = withContext(Dispatchers.IO) { readHistory(query) }
            adapter.submitList(visits)
            binding.empty.isVisible = visits.isEmpty()
        }
    }

    private fun readHistory(query: String): List<HistoryStore.Visit> = try {
        ledon.history.search(query, MAX_ROWS)
    } catch (e: SQLiteException) {
        emptyList()
    }

    private fun open(visit: HistoryStore.Visit) {
        ledon.engine.loadInActive(visit.url)
        finish()
    }

    private fun delete(visit: HistoryStore.Visit) {
        lifecycleScope.launch {
            withContext(Dispatchers.IO) { runCatchingSql { ledon.history.delete(visit.id) } }
            reload()
        }
    }

    private fun confirmClear() {
        MaterialAlertDialogBuilder(this)
            .setMessage(R.string.clear_history_confirm)
            .setPositiveButton(R.string.clear) { _, _ ->
                lifecycleScope.launch {
                    withContext(Dispatchers.IO) { runCatchingSql { ledon.history.clear() } }
                    reload()
                }
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private inline fun runCatchingSql(block: () -> Unit) {
        try {
            block()
        } catch (e: SQLiteException) {
            // The list is reloaded either way and shows what is actually stored.
        }
    }

    private companion object {
        const val MAX_ROWS = 500
    }
}

private class HistoryAdapter(
    private val onOpen: (HistoryStore.Visit) -> Unit,
    private val onDelete: (HistoryStore.Visit) -> Unit,
) : ListAdapter<HistoryStore.Visit, HistoryAdapter.Holder>(DIFF) {
    class Holder(val binding: ItemHistoryBinding) : RecyclerView.ViewHolder(binding.root)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder =
        Holder(ItemHistoryBinding.inflate(LayoutInflater.from(parent.context), parent, false))

    override fun onBindViewHolder(holder: Holder, position: Int) {
        val visit = getItem(position)
        val binding = holder.binding
        val context = binding.root.context
        val time = DateUtils.formatDateTime(
            context,
            visit.visitedAt,
            DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_ABBREV_ALL,
        )
        binding.historyTitle.text = visit.title.ifBlank { visit.url }
        binding.historyUrl.text = context.getString(R.string.history_row_detail, time, visit.url)
        binding.historyRow.setOnClickListener { onOpen(visit) }
        binding.historyDelete.setOnClickListener { onDelete(visit) }
    }

    private companion object {
        val DIFF = object : DiffUtil.ItemCallback<HistoryStore.Visit>() {
            override fun areItemsTheSame(oldItem: HistoryStore.Visit, newItem: HistoryStore.Visit) = oldItem.id == newItem.id

            override fun areContentsTheSame(oldItem: HistoryStore.Visit, newItem: HistoryStore.Visit) = oldItem == newItem
        }
    }
}
