/**
 * The wish lists, for every page that shows them. The Projects page has them if it's turned on, and otherwise the Planner.
 */

const PLANNER_LIST = 'fitscat_planner_list';  // the list that was open last

const WishLists = Vue.reactive({
    lists: [],
    wishes: [],
    listId: Number(localStorage.getItem(PLANNER_LIST)),
    opened: null,  // { wish } that the Planner should show

    get list() { return this.lists.find(l => l.id === this.listId) || this.lists[0]; },
    get listed() { return this.wishes.filter(w => w.list_id === this.list?.id); },
    // The equipment of the open list: that of its profile, or of the target that was added last
    get rig() { return this.list?.telescope ? this.list : this.listed[this.listed.length - 1]; },

    async load() { Object.assign(this, (await ApiService.planner.getWishes()).data); },

    open({ id }) {
        this.listId = id;
        localStorage.setItem(PLANNER_LIST, id);
    },

    async save(values, wish = null) {
        const saved = (await ApiService.planner.saveWish(values, wish?.id)).data;
        this.wishes = wish ? this.wishes.map(w => w.id === saved.id ? saved : w) : [...this.wishes, saved];
        return saved;
    },
    async remove(wish) {
        await ApiService.planner.removeWish(wish.id);
        this.wishes = this.wishes.filter(w => w.id !== wish.id);
    },

    async saveList(values, list = null) {
        const saved = (await ApiService.planner.saveWishList(values, list?.id)).data;
        this.lists = list ? this.lists.map(l => l.id === saved.id ? saved : l) : [...this.lists, saved];
        this.open(saved);
    },
    async removeList(list) {
        await ApiService.planner.removeWishList(list.id);
        this.lists = this.lists.filter(l => l.id !== list.id);
        this.wishes = this.wishes.filter(w => w.list_id !== list.id);
        this.open(this.lists[0]);
    },
});
