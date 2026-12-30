package com.ftjdfr.travelexpensecompact;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Rect;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions;

// Accept only the scanner's already resized pixel data. No paths, URIs or disk cache.
@CapacitorPlugin(name = "ReceiptReader")
public class ReceiptReader extends Plugin {
    @PluginMethod
    public void read(PluginCall call) {
        String image = call.getString("image", "");
        if (image.isEmpty() || image.length() > 3333336) {
            call.reject("Invalid image size");
            return;
        }
        try {
            byte[] bytes = Base64.decode(image, Base64.NO_WRAP);
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
            if (options.outWidth <= 0 || options.outHeight <= 0 ||
                options.outWidth > 3000 || options.outHeight > 3000) {
                call.reject("Invalid dimensions");
                return;
            }
            Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            if (bitmap == null) { call.reject("Cannot decode image"); return; }
            TextRecognizer reader = TextRecognition.getClient(new ChineseTextRecognizerOptions.Builder().build());
            reader.process(InputImage.fromBitmap(bitmap, 0)).addOnCompleteListener(task -> {
                try {
                    if (!task.isSuccessful()) { call.reject("Cannot read text"); return; }
                    JSArray lines = new JSArray();
                    for (Text.TextBlock block : task.getResult().getTextBlocks()) {
                        for (Text.Line line : block.getLines()) {
                            Rect bounds = line.getBoundingBox();
                            if (bounds == null || lines.length() >= 500) continue;
                            JSObject item = new JSObject();
                            item.put("text", line.getText());
                            item.put("x", bounds.left);
                            item.put("y", bounds.centerY());
                            item.put("height", bounds.height());
                            lines.put(item);
                        }
                    }
                    JSObject data = new JSObject();
                    data.put("lines", lines);
                    call.resolve(data);
                } finally {
                    reader.close();
                    bitmap.recycle();
                }
            });
        } catch (RuntimeException error) {
            call.reject("Text reader unavailable");
        }
    }
}
