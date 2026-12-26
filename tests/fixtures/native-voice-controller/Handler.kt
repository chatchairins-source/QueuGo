package android.os
class Looper { companion object { fun getMainLooper()=Looper() } }
class Handler(l:Looper) { companion object { val immediate=java.util.concurrent.ConcurrentLinkedQueue<Runnable>(); val delayed=mutableListOf<Runnable>(); fun drain(){while(true){val r=immediate.poll()?:return; r.run()}}; fun tick(){val all=delayed.toList();delayed.clear();all.forEach{it.run()}} }; fun post(r:Runnable):Boolean {immediate.add(r);return true}; fun postDelayed(r:Runnable,d:Long):Boolean{delayed.add(r);return true}; fun removeCallbacks(r:Runnable){delayed.removeAll{it===r}} }
