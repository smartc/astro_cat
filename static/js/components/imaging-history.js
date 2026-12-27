/**
 * Overview cards: one year of imaging, and integration time by year or equipment.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NIGHT_COLORS = [['#b5d3f5', 'Under 3 h'], ['#6daaea', '3 to 6 h'], ['#257de0', '6 to 9 h'], ['#124a8c', 'Over 9 h']];
const CHART_HEIGHT = 140;
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const ImagingYear = {
    data: () => ({ year: new Date().getFullYear(), nightColors: NIGHT_COLORS, height: CHART_HEIGHT }),

    computed: {
        nights() { return this.$root.imagingHistory.nights; },
        years() {
            const first = Number(Object.keys(this.nights)[0]?.slice(0, 4)) || this.thisYear;
            return Array.from({ length: this.thisYear - first + 1 }, (_, i) => this.thisYear - i);
        },
        thisYear() { return new Date().getFullYear(); },
        // { 2026: [hours in January, ...] }
        hoursByMonth() {
            const result = Object.fromEntries(this.years.map(y => [y, Array(12).fill(0)]));
            for (const [date, hours] of Object.entries(this.nights)) {
                const months = result[date.slice(0, 4)];
                if (months) months[Number(date.slice(5, 7)) - 1] += hours;
            }
            return result;
        },
        // Up to 7 finished years
        averageYears() { return this.years.slice(1, 8); },
        summary() {
            const nights = Object.keys(this.nights).filter(d => d.startsWith(`${this.year}-`));
            const hours = nights.reduce((sum, d) => sum + this.nights[d], 0);
            return `${Math.round(hours)} h on ${dashCount(nights.length, 'night')}`;
        },
        // The same for every year, so years can be compared
        axis() {
            const highest = Math.max(1, ...Object.values(this.hoursByMonth).flat());
            const step = [1, 2, 5, 10, 20, 25, 50].find(s => highest / s <= 5) || Math.ceil(highest / 500) * 100;
            const top = Math.ceil(highest / step) * step;
            return { top, marks: Array.from({ length: top / step + 1 }, (_, i) => i * step) };
        },
        months() {
            const count = this.averageYears.length;
            return MONTHS.map((label, i) => {
                const hours = this.hoursByMonth[this.year][i];
                const average = count ? this.averageYears.reduce((sum, y) => sum + this.hoursByMonth[y][i], 0) / count : null;
                return {
                    label, hours, average,
                    tip: `${label} ${this.year}: ${hours.toFixed(1)} h` + (count ? `. Average: ${average.toFixed(1)} h` : ''),
                };
            });
        },
        weeks() {
            const day = new Date(this.year, 0, 1, 12);
            day.setDate(1 - day.getDay());
            const today = isoDate(new Date()), weeks = [];
            let month = -1;
            while (day.getFullYear() <= this.year) {
                const week = { label: '', days: [] };
                for (let i = 0; i < 7; i++, day.setDate(day.getDate() + 1)) {
                    const date = isoDate(day), hours = this.nights[date], future = date > today;
                    if (day.getFullYear() !== this.year) {
                        week.days.push({ style: {} });
                        continue;
                    }
                    if (day.getMonth() !== month && day.getDate() < 8) {
                        month = day.getMonth();
                        week.label = MONTHS[month];
                    }
                    const color = hours === undefined ? '#e8ebf0' : NIGHT_COLORS[hours < 3 ? 0 : hours < 6 ? 1 : hours < 9 ? 2 : 3][0];
                    week.days.push({
                        tip: future ? null : `${dashDate(date)}: ${hours === undefined ? 'no imaging' : hours.toFixed(1) + ' h'}`,
                        style: future ? { border: '1px solid #d9dde5' } : { background: color },
                    });
                }
                weeks.push(week);
            }
            return weeks;
        },
    },

    template: `
        <section class="bg-white rounded-lg shadow-md p-5 min-w-0">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h2 class="text-xl font-bold text-gray-800">Imaging in {{ year }} <span class="text-base font-normal text-gray-600">{{ summary }}</span></h2>
                <div class="flex gap-2">
                    <button type="button" class="dash-button square" aria-label="Previous year" :disabled="year === years[years.length - 1]" @click="year--">‹</button>
                    <select v-model="year" aria-label="Year" class="dash-button"><option v-for="y in years" :key="y" :value="y">{{ y }}</option></select>
                    <button type="button" class="dash-button square" aria-label="Next year" :disabled="year === thisYear" @click="year++">›</button>
                </div>
            </div>

            <h3 class="text-sm font-semibold mb-2">Hours by month</h3>
            <div class="flex" style="gap: 6px">
                <div class="relative text-xs text-gray-600" style="width: 32px" aria-hidden="true">
                    <span v-for="mark in axis.marks" :key="mark" class="absolute right-0" :style="{ top: fromTop(mark), transform: 'translateY(-50%)' }">{{ mark }} h</span>
                </div>
                <div class="relative flex-1 min-w-0">
                    <div v-for="mark in axis.marks" :key="mark" class="absolute left-0 right-0 border-t border-gray-200" :style="{ top: fromTop(mark) }"></div>
                    <div class="year-chart relative">
                        <div v-for="month in months" :key="month.label" :title="month.tip">
                            <div class="relative" :style="{ height: height + 'px' }">
                                <div class="absolute bottom-0" :style="{ left: '50%', transform: 'translateX(-50%)', width: 'min(24px, 70%)', height: size(month.hours), background: '#257de0', borderRadius: '4px 4px 0 0' }"></div>
                                <div v-if="month.average !== null" class="absolute" :style="{ bottom: size(month.average), left: '12%', right: '12%', borderTop: '2px dashed #5b6575' }"></div>
                            </div>
                            <div class="text-center text-xs text-gray-600 mt-1">{{ month.label }}</div>
                        </div>
                    </div>
                </div>
            </div>
            <p v-if="averageYears.length" class="flex items-center text-sm text-gray-600 mt-2">
                <span class="mr-2" style="width: 18px; border-top: 2px dashed #5b6575"></span>
                Average, {{ averageYears[averageYears.length - 1] }} to {{ averageYears[0] }}
            </p>

            <h3 class="text-sm font-semibold mt-4 mb-1">Nights</h3>
            <div class="overflow-x-auto" tabindex="0" role="region" aria-label="Imaging calendar for the whole year">
                <div class="year-calendar" :style="{ gridTemplateColumns: 'repeat(' + weeks.length + ', minmax(0, 1fr))' }">
                    <div v-for="(week, w) in weeks" :key="w" class="min-w-0">
                        <div class="text-xs text-gray-600 whitespace-nowrap" style="height: 20px">{{ week.label }}</div>
                        <i v-for="(day, d) in week.days" :key="d" :title="day.tip" :style="day.style"></i>
                    </div>
                </div>
            </div>
            <div class="sky-legend mt-2">
                <span v-for="[color, label] in nightColors" :key="label"><i style="width: 12px; height: 12px; border-radius: 3px" :style="{ background: color }"></i>{{ label }}</span>
            </div>
        </section>
    `,

    methods: {
        size(hours) { return `${hours / this.axis.top * CHART_HEIGHT}px`; },
        fromTop(hours) { return `${CHART_HEIGHT - hours / this.axis.top * CHART_HEIGHT}px`; },
    },
};

const IntegrationTime = {
    components: { 'dash-switch': DashSwitch },
    data: () => ({ by: 'year' }),
    computed: {
        history() { return this.$root.imagingHistory; },
        rows() { return this.history.totals[this.by]; },
        longest() { return Math.max(0.1, ...this.rows.map(r => r.hours)); },
    },
    template: `
        <section class="bg-white rounded-lg shadow-md p-6 min-w-0">
            <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
                <h2 class="text-xl font-bold text-gray-800">Integration Time <span class="text-base font-normal text-gray-600">{{ history.hours.toLocaleString() }} h in all</span></h2>
                <dash-switch v-model="by" :options="[['year', 'Year'], ['telescope', 'Telescope'], ['camera', 'Camera'], ['rig', 'Rig']]" label="Group by"></dash-switch>
            </div>
            <div v-for="row in rows" :key="row.name" class="flex items-center text-sm py-1" style="gap: 14px">
                <span class="break-words" :style="{ width: by === 'year' ? '3rem' : 'min(34%, 230px)' }">{{ row.name }}</span>
                <span class="hours-bar flex-1" aria-hidden="true"><i :style="{ width: row.hours / longest * 100 + '%' }"></i></span>
                <span class="text-right text-gray-600 whitespace-nowrap" style="width: 140px">{{ row.hours }} h, {{ dashCount(row.targets, 'target') }}</span>
            </div>
        </section>
    `,
    methods: { dashCount },
};
