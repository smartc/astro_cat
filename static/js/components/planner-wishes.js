/**
 * The planner's wish list, with the framing of each target.
 */

const PlannerWishes = {
    props: { wishes: Array },
    emits: ['open', 'remove'],

    data: () => ({ removing: null }),

    methods: {
        about(wish) { return [wish.target.common, wish.target.kind].filter(Boolean).join(' · '); },
        panels: ({ columns, rows }) => columns * rows > 1 ? `${columns} × ${rows}` : '1',
        download() { TargetScheduler.download(this.wishes, `AstroCat wish list ${new Date().toLocaleDateString('sv')}`); },
        // A second click removes it
        remove(wish) {
            if (this.removing === wish.id) this.$emit('remove', wish);
            this.removing = this.removing === wish.id ? null : wish.id;
        },
    },

    template: `
        <section class="bg-white rounded-lg shadow-md p-5 mb-5" aria-label="Wish list">
            <div class="flex flex-wrap items-center gap-3 mb-2">
                <h3 class="text-lg font-bold text-gray-800 mr-auto">Wish list</h3>
                <button type="button" class="dash-button" title="A CSV file for the bulk import of targets" @click="download">Export for Target Scheduler</button>
            </div>
            <div class="frame-table-box"><table class="frame-table planner-list">
                <thead><tr><th scope="col" class="total">Target</th><th scope="col">Telescope and camera</th><th scope="col">Panels</th><th scope="col">Rotation</th><th></th></tr></thead>
                <tbody><tr v-for="wish in wishes" :key="wish.id">
                    <th scope="row" class="total"><button type="button" @click="$emit('open', wish)">{{ wish.name }}</button> <small>{{ about(wish) }}</small></th>
                    <td>{{ wish.telescope }} · {{ wish.camera }}</td><td>{{ panels(wish) }}</td><td>{{ wish.rotation }}°</td>
                    <td><button type="button" class="dash-button small" @click="remove(wish)" @blur="removing = null">{{ removing === wish.id ? 'Remove it?' : 'Remove' }}</button></td>
                </tr></tbody>
            </table></div>
        </section>
    `,
};
