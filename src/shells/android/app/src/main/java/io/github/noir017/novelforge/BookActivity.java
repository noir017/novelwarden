package io.github.noir017.novelforge;

/**
 * 另开的书窗口（页面「新窗口中打开项目」开的那本）：窗口本身就是 {@link MainActivity}，要开的页面经
 * {@link MainActivity#EXTRA_TARGET} 传进来。单独一个类只为在清单里换启动方式——documentLaunchMode="always"，
 * 每开一个就是最近任务里单独一张卡片，能来回切、能分屏；MainActivity 得留着 singleTask，桌面图标与通知都回到它。
 */
public class BookActivity extends MainActivity {
}
