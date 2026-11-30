import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:gal/gal.dart';
import 'package:material_ui/material_ui.dart';

import 'appearance.dart';
import 'domain.dart';
import 'media_files.dart';

Future<void> openImageGallery(
  BuildContext context,
  List<Fields> entries,
  Fields selected, {
  required MediaFiles files,
  required String scope,
  required Fields Function(Fields) metadata,
  required Future<void> Function() sync,
}) async {
  final images = entries.where((entry) => entry['kind'] == 'image').toList();
  final index = images.indexWhere((entry) => entry['uid'] == selected['uid']);
  if (index < 0) return;
  await Navigator.push<void>(
    context,
    MaterialPageRoute<void>(
      builder: (_) => ImageGallery(
        count: images.length,
        initialIndex: index,
        load: (index) {
          final entry = images[index];
          return files.find(
            text(entry['client_media_id']),
            metadata(entry),
            scope,
          );
        },
        sync: sync,
      ),
    ),
  );
}

Future<void> showImageActions(
  BuildContext context,
  File file, {
  VoidCallback? onDelete,
}) async {
  final save = await showModalBottomSheet<bool>(
    context: context,
    builder: (context) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          ListTile(
            leading: const Icon(Icons.save_alt),
            title: const Text('保存原图到相册'),
            onTap: () => Navigator.pop(context, true),
          ),
          if (onDelete != null)
            ListTile(
              leading: const Icon(Icons.delete_outline),
              title: const Text('删除这条内容'),
              onTap: () => Navigator.pop(context, false),
            ),
        ],
      ),
    ),
  );
  if (!context.mounted) return;
  if (save == false) onDelete?.call();
  if (save != true) return;
  try {
    if (!await Gal.requestPermission()) {
      if (context.mounted) message(context, '请在系统设置中允许保存照片');
      return;
    }
    await Gal.putImageBytes(
      await file.readAsBytes(),
      name: 'GXTodo-${DateTime.now().microsecondsSinceEpoch}',
    );
    if (context.mounted) message(context, '原图已保存到相册');
  } catch (error) {
    if (!context.mounted) return;
    message(context, switch (error) {
      GalException(type: GalExceptionType.permissionDenied) => '请在系统设置中允许保存照片',
      GalException(type: GalExceptionType.notSupportedFormat) => '系统相册不支持此原图格式',
      GalException(type: GalExceptionType.notEnoughSpace) => '手机存储空间不足',
      _ => '保存图片失败，请重试',
    });
  }
}

class ImageGallery extends StatefulWidget {
  const ImageGallery({
    super.key,
    required this.count,
    required this.initialIndex,
    required this.load,
    required this.sync,
  });

  final int count, initialIndex;
  final Future<File?> Function(int) load;
  final Future<void> Function() sync;

  @override
  State<ImageGallery> createState() => _ImageGalleryState();
}

class _ImageGalleryState extends State<ImageGallery> {
  static const _android = MethodChannel('net.icycloud.fdtodolist/image-viewer');
  late int index = widget.initialIndex;
  late final pages = PageController(initialPage: index);
  final loads = <int, Future<File?>>{};
  final transform = TransformationController();
  bool zoomed = false, controls = true;

  Future<void> systemBars(bool immersive) async {
    try {
      if (Platform.isAndroid) {
        await _android.invokeMethod<void>('immersive', immersive);
      } else if (Platform.isIOS) {
        await SystemChrome.setEnabledSystemUIMode(
          immersive ? SystemUiMode.immersiveSticky : SystemUiMode.edgeToEdge,
        );
      }
    } on PlatformException {
      // The viewer still occupies the entire app window.
    }
  }

  @override
  void initState() {
    super.initState();
    transform.addListener(_zoomChanged);
    unawaited(systemBars(true));
  }

  void _zoomChanged() {
    final next = transform.value.getMaxScaleOnAxis() > 1.01;
    if (zoomed != next) setState(() => zoomed = next);
  }

  @override
  void dispose() {
    unawaited(systemBars(false));
    pages.dispose();
    transform.dispose();
    super.dispose();
  }

  Future<File?> _retry(int index) async {
    try {
      await widget.sync();
    } catch (_) {
      // An original may already be available after partial synchronization.
    }
    return widget.load(index);
  }

  Widget _page(int page) => FutureBuilder<File?>(
    future: loads.putIfAbsent(page, () => widget.load(page)),
    builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return const Center(
          child: CircularProgressIndicator(color: Colors.white),
        );
      }
      final file = snapshot.data;
      if (file == null) {
        return Center(
          child: TextButton(
            style: TextButton.styleFrom(foregroundColor: Colors.white),
            onPressed: () => setState(() => loads[page] = _retry(page)),
            child: const Text('原图尚未同步，点此重试'),
          ),
        );
      }
      return GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => setState(() => controls = !controls),
        onLongPress: () => showImageActions(context, file),
        child: InteractiveViewer(
          transformationController: page == index ? transform : null,
          panEnabled: zoomed,
          minScale: 1,
          maxScale: 8,
          child: SizedBox.expand(
            child: Image.file(
              file,
              fit: BoxFit.contain,
              cacheWidth: 2048,
              errorBuilder: (_, _, _) => const Center(
                child: Text(
                  '系统暂不支持预览此原图格式',
                  style: TextStyle(color: Colors.white),
                ),
              ),
            ),
          ),
        ),
      );
    },
  );

  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: Colors.black,
    body: Stack(
      fit: StackFit.expand,
      children: [
        PageView.builder(
          controller: pages,
          scrollDirection: Axis.vertical,
          physics: zoomed ? const NeverScrollableScrollPhysics() : null,
          itemCount: widget.count,
          onPageChanged: (page) => setState(() => index = page),
          itemBuilder: (_, page) => _page(page),
        ),
        if (controls)
          SafeArea(
            child: Align(
              alignment: Alignment.topCenter,
              child: Row(
                children: [
                  IconButton(
                    tooltip: '关闭图片',
                    style: IconButton.styleFrom(
                      backgroundColor: Colors.black54,
                      foregroundColor: Colors.white,
                    ),
                    onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close),
                  ),
                  Expanded(
                    child: Center(
                      heightFactor: 1,
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          color: Colors.black54,
                          borderRadius: BorderRadius.circular(16),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 5,
                          ),
                          child: Text(
                            '${index + 1} / ${widget.count}',
                            style: const TextStyle(color: Colors.white),
                          ),
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 48),
                ],
              ),
            ),
          ),
      ],
    ),
  );
}
