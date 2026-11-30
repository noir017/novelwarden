package io.github.noir017.novelforge;

import android.content.Context;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuInflater;
import android.view.MenuItem;
import android.view.View;
import android.webkit.WebView;
import android.widget.PopupMenu;

/**
 * 页面说正文区有自己的选字浮条时（{@link #setOwnSelectionUi}，经 MainActivity 的 SELECTION_HOOK 转过来），选中一段字时不弹
 * 系统的选字工具条（剪切 / 复制 / 全选那一条），由页面的浮条（media/src/editor/selectionBar.ts）接手。
 *
 * 做法：Chromium 要弹工具条时调 {@code startActionMode(callback, TYPE_FLOATING)}，这里交回一个什么都不画的 {@link Silent}。
 * - 不能把菜单清空了事：系统的浮动工具条菜单空了照样弹一个空框（AOSP LocalFloatingToolbarPopup.show 不判空）。
 * - 不能返回 null：Chromium 拿不到 ActionMode 会把选区清掉（SelectionPopupControllerImpl.showActionModeOrClearOnFailure）。
 * Silent 照样接 Chromium 的 invalidate / finish，选区与两头的把手都还在。
 *
 * 只拦选中一段的那种：先让 Chromium 往 Silent 的菜单里填一遍（它在 onPrepareActionMode 里填），有「复制」或「剪切」才是选中了
 * 一段（标题是系统的 android.R.string.copy / cut，Chromium 的 SelectActionMenuHelper 这么取）。只有一个光标时（点一下光标弹的
 * 「粘贴」）照旧交给系统。认不出来时也交给系统——退回的是改之前的样子，不会什么都没有。
 */
final class ShellWebView extends WebView {
    /** 页面那边的 JavaBridge 线程写、UI 线程读。 */
    private volatile boolean ownSelectionUi;

    ShellWebView(Context context) {
        super(context);
    }

    void setOwnSelectionUi(boolean own) {
        ownSelectionUi = own;
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback, int type) {
        if (type == ActionMode.TYPE_FLOATING && ownSelectionUi) {
            Silent silent = new Silent(callback);
            if (silent.claim()) return silent;
        }
        return super.startActionMode(callback, type);
    }

    /** 不画任何东西的 ActionMode：Chromium 以为工具条开着，其实没有。 */
    private final class Silent extends ActionMode {
        private final ActionMode.Callback callback;
        private final Menu menu;
        private CharSequence title;
        private CharSequence subtitle;
        private View customView;
        private boolean finished;

        Silent(ActionMode.Callback callback) {
            this.callback = callback;
            this.menu = new PopupMenu(getContext(), ShellWebView.this).getMenu();
            setType(ActionMode.TYPE_FLOATING);
        }

        /** 让 Chromium 填一遍菜单，选中了一段才接下来。 */
        boolean claim() {
            if (!callback.onCreateActionMode(this, menu)) return false;
            callback.onPrepareActionMode(this, menu);
            return hasRangeItems();
        }

        private boolean hasRangeItems() {
            String copy = getContext().getString(android.R.string.copy);
            String cut = getContext().getString(android.R.string.cut);
            for (int i = 0; i < menu.size(); i++) {
                MenuItem item = menu.getItem(i);
                int id = item.getItemId();
                if (id == android.R.id.copy || id == android.R.id.cut) return true;
                CharSequence t = item.getTitle();
                if (t != null && (copy.contentEquals(t) || cut.contentEquals(t))) return true;
            }
            return false;
        }

        @Override public void setTitle(CharSequence t) { title = t; }
        @Override public void setTitle(int resId) { title = resId == 0 ? null : getContext().getString(resId); }
        @Override public void setSubtitle(CharSequence s) { subtitle = s; }
        @Override public void setSubtitle(int resId) { subtitle = resId == 0 ? null : getContext().getString(resId); }
        @Override public void setCustomView(View v) { customView = v; }
        @Override public CharSequence getTitle() { return title; }
        @Override public CharSequence getSubtitle() { return subtitle; }
        @Override public View getCustomView() { return customView; }
        @Override public Menu getMenu() { return menu; }
        @Override public MenuInflater getMenuInflater() { return new MenuInflater(getContext()); }

        @Override
        public void invalidate() {
            if (!finished) callback.onPrepareActionMode(this, menu);
        }

        @Override
        public void finish() {
            if (finished) return;
            finished = true;
            callback.onDestroyActionMode(this);
        }
    }
}
