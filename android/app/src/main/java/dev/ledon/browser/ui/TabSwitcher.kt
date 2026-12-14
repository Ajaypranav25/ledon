package dev.ledon.browser.ui

import android.graphics.Typeface
import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.isVisible
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.bottomsheet.BottomSheetDialog
import dev.ledon.browser.R
import dev.ledon.browser.browser.BrowserEngine
import dev.ledon.browser.browser.BrowserState
import dev.ledon.browser.browser.TabInfo
import dev.ledon.browser.browser.isStartPage
import dev.ledon.browser.databinding.ItemTabBinding
import dev.ledon.browser.databinding.SheetTabsBinding
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** The tab switcher bottom sheet: open, close and add tabs. */
class TabSwitcher(
    private val activity: AppCompatActivity,
    private val engine: BrowserEngine,
    private val onNewTab: () -> Unit,
) {
    private var dialog: BottomSheetDialog? = null
    private var updates: Job? = null

    fun show() {
        if (dialog?.isShowing == true) return
        val binding = SheetTabsBinding.inflate(activity.layoutInflater)
        val adapter = TabAdapter(
            onOpen = { id ->
                engine.switchTo(id)
                dismiss()
            },
            onClose = { id -> engine.closeTab(id) },
        )
        binding.tabList.layoutManager = LinearLayoutManager(activity)
        binding.tabList.adapter = adapter
        binding.newTabButton.setOnClickListener {
            dismiss()
            onNewTab()
        }
        val sheet = BottomSheetDialog(activity)
        sheet.setContentView(binding.root)
        sheet.setOnDismissListener {
            updates?.cancel()
            updates = null
            dialog = null
        }
        updates = activity.lifecycleScope.launch { engine.state.collect(adapter::submit) }
        dialog = sheet
        sheet.show()
    }

    fun dismiss() {
        dialog?.dismiss()
    }
}

private class TabAdapter(
    private val onOpen: (Int) -> Unit,
    private val onClose: (Int) -> Unit,
) : ListAdapter<TabAdapter.Row, TabAdapter.Holder>(DIFF) {
    data class Row(val info: TabInfo, val active: Boolean)

    class Holder(val binding: ItemTabBinding) : RecyclerView.ViewHolder(binding.root)

    fun submit(state: BrowserState) = submitList(state.tabs.map { Row(it, it.id == state.activeId) })

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder =
        Holder(ItemTabBinding.inflate(LayoutInflater.from(parent.context), parent, false))

    override fun onBindViewHolder(holder: Holder, position: Int) {
        val row = getItem(position)
        val binding = holder.binding
        val context = binding.root.context
        val startPage = isStartPage(row.info.url)
        binding.tabTitle.text = when {
            startPage -> context.getString(R.string.start_page_title)
            row.info.title.isBlank() -> context.getString(R.string.untitled)
            else -> row.info.title
        }
        binding.tabTitle.setTypeface(null, if (row.active) Typeface.BOLD else Typeface.NORMAL)
        binding.tabUrl.text = if (startPage) "" else row.info.url
        binding.tabUrl.isVisible = !startPage
        binding.tabRow.setOnClickListener { onOpen(row.info.id) }
        binding.tabClose.setOnClickListener { onClose(row.info.id) }
    }

    private companion object {
        val DIFF = object : DiffUtil.ItemCallback<Row>() {
            override fun areItemsTheSame(oldItem: Row, newItem: Row) = oldItem.info.id == newItem.info.id

            override fun areContentsTheSame(oldItem: Row, newItem: Row) = oldItem == newItem
        }
    }
}
