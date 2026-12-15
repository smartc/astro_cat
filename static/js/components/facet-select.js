/**
 * Facet Select
 *
 * Multi-select checkbox dropdown showing a count per value. Options come from
 * the /api/session-search facets, so they already reflect the other selections.
 *
 * Usage: <facet-select label="Camera" all-text="All Cameras" :options="facets.cameras"
 *                      v-model="criteria.cameras" @change="reload"></facet-select>
 */

const FACET_NONE_VALUE = '__none__';

const FacetSelect = {
    props: {
        label: { type: String, required: true },
        allText: { type: String, default: 'All' },
        options: { type: Array, default: () => [] },
        modelValue: { type: Array, default: () => [] },
    },
    emits: ['update:modelValue', 'change'],

    template: `
        <div class="relative">
            <label class="block text-xs font-medium text-gray-700 mb-1">{{ label }}</label>
            <button type="button" @click="open = !open" class="filter-button" :class="{ 'border-blue-500 bg-blue-50': modelValue.length }">
                <span class="truncate">{{ summary }}</span>
                <span class="text-gray-400 ml-1">▼</span>
            </button>
            <div v-show="open" class="filter-dropdown" style="max-height: 320px;">
                <div v-if="options.length > 8" class="p-2 border-b sticky top-0 bg-white">
                    <input v-model="text" type="text" placeholder="Type to filter..." class="w-full text-xs border border-gray-300 rounded px-2 py-1">
                </div>
                <div class="p-1">
                    <div v-if="modelValue.length" class="filter-option text-blue-600" @click="clear">Clear selection</div>
                    <label v-for="opt in visible" :key="opt.value" class="filter-option flex justify-between" :class="{ 'text-gray-400': opt.count === 0 }">
                        <span>
                            <input type="checkbox" :checked="modelValue.includes(opt.value)" @change="toggle(opt.value)">
                            {{ display(opt.value) }}
                        </span>
                        <span class="text-gray-400 ml-3">{{ opt.count }}</span>
                    </label>
                    <div v-if="visible.length === 0" class="filter-option text-gray-400">No values</div>
                </div>
            </div>
        </div>
    `,

    data() {
        return { open: false, text: '' };
    },

    computed: {
        visible() {
            const t = this.text.toLowerCase();
            return t ? this.options.filter(o => this.display(o.value).toLowerCase().includes(t)) : this.options;
        },
        summary() {
            if (!this.modelValue.length) return this.allText;
            if (this.modelValue.length === 1) return this.display(this.modelValue[0]);
            return `${this.modelValue.length} selected`;
        },
    },

    methods: {
        display(v) {
            return v === FACET_NONE_VALUE ? '(none)' : v;
        },
        toggle(value) {
            const next = this.modelValue.includes(value)
                ? this.modelValue.filter(v => v !== value)
                : [...this.modelValue, value];
            this.$emit('update:modelValue', next);
            this.$emit('change', next);
        },
        clear() {
            this.$emit('update:modelValue', []);
            this.$emit('change', []);
        },
        onDocumentClick(e) {
            if (this.open && !this.$el.contains(e.target)) this.open = false;
        },
    },

    mounted() {
        document.addEventListener('click', this.onDocumentClick, true);
    },

    beforeUnmount() {
        document.removeEventListener('click', this.onDocumentClick, true);
    },
};

window.FacetSelect = FacetSelect;
