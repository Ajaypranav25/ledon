package dev.ledon.browser.ui

import android.content.Context
import android.database.sqlite.SQLiteException
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.Filter
import android.widget.Filterable
import dev.ledon.browser.databinding.ItemSuggestionBinding
import dev.ledon.browser.history.HistoryStore

/** History suggestions for the address bar; filtering runs on the Filter's worker thread. */
class AddressSuggestions(private val context: Context, private val history: HistoryStore) : BaseAdapter(), Filterable {
    private var items: List<HistoryStore.Visit> = emptyList()

    override fun getCount(): Int = items.size

    override fun getItem(position: Int): HistoryStore.Visit = items[position]

    override fun getItemId(position: Int): Long = items[position].id

    override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
        val binding = convertView?.tag as? ItemSuggestionBinding
            ?: ItemSuggestionBinding.inflate(LayoutInflater.from(context), parent, false).also { it.root.tag = it }
        val visit = items[position]
        binding.suggestionTitle.text = visit.title.ifBlank { visit.url }
        binding.suggestionUrl.text = visit.url
        return binding.root
    }

    private val filter = object : Filter() {
        override fun performFiltering(constraint: CharSequence?): FilterResults {
            val query = constraint?.toString()?.trim().orEmpty()
            val found = if (query.isEmpty()) {
                emptyList()
            } else {
                try {
                    history.suggestions(query, MAX_SUGGESTIONS)
                } catch (e: SQLiteException) {
                    emptyList()
                }
            }
            return FilterResults().apply {
                values = found
                count = found.size
            }
        }

        override fun publishResults(constraint: CharSequence?, results: FilterResults?) {
            items = (results?.values as? List<*>)?.filterIsInstance<HistoryStore.Visit>().orEmpty()
            if (items.isEmpty()) notifyDataSetInvalidated() else notifyDataSetChanged()
        }

        override fun convertResultToString(resultValue: Any?): CharSequence =
            (resultValue as? HistoryStore.Visit)?.url ?: ""
    }

    override fun getFilter(): Filter = filter

    private companion object {
        const val MAX_SUGGESTIONS = 8
    }
}
